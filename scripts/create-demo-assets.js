// Creates disposable Stellar TESTNET demo assets for the screener.
// Two issuers: one with revocable+clawback flags ("risky"), one immutable ("safe").
// Keys are generated fresh, funded by Friendbot, used once, and NOT saved.
// Only public keys and transaction hashes are written to demo.json.
const StellarSdk = require('@stellar/stellar-sdk');
const fs = require('fs');
const path = require('path');

const server = new StellarSdk.Horizon.Server('https://horizon-testnet.stellar.org');
const NET = StellarSdk.Networks.TESTNET;

async function fund(kp) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!r.ok) throw new Error('friendbot failed ' + r.status);
  await r.json();
}
async function submit(kp, ops) {
  let acct; for(let i=0;;i++){ try{ acct = await server.loadAccount(kp.publicKey()); break; }catch(e){ if(i>5) throw e; await new Promise(r=>setTimeout(r,2000)); } }
  const tx = new StellarSdk.TransactionBuilder(acct, { fee: StellarSdk.BASE_FEE, networkPassphrase: NET });
  ops.forEach(op => tx.addOperation(op));
  const built = tx.setTimeout(120).build();
  built.sign(kp);
  const body = new URLSearchParams({ tx: built.toEnvelope().toXDR('base64') });
  let lastErr;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch('https://horizon-testnet.stellar.org/transactions', { method: 'POST', body });
      const res = await r.json();
      if (!r.ok) throw new Error('submit failed: ' + JSON.stringify(res.extras || res));
      return res.hash;
    } catch (e) {
      if (String(e.message).startsWith('submit failed')) throw e;
      lastErr = e; await new Promise(r => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function makeAsset({ code, flags, holders }) {
  const issuer = StellarSdk.Keypair.random();
  const distributor = StellarSdk.Keypair.random();
  await fund(issuer); await fund(distributor);
  const asset = new StellarSdk.Asset(code, issuer.publicKey());
  const hashes = {};
  if (flags) {
    hashes.setFlags = await submit(issuer, [StellarSdk.Operation.setOptions({ setFlags: flags })]);
  }
  hashes.trustline = await submit(distributor, [StellarSdk.Operation.changeTrust({ asset })]);
  hashes.issue = await submit(issuer, [StellarSdk.Operation.payment({ destination: distributor.publicKey(), asset, amount: '1000000' })]);
  const holderKeys = [];
  for (const amt of holders) {
    const h = StellarSdk.Keypair.random();
    await fund(h);
    await submit(h, [StellarSdk.Operation.changeTrust({ asset })]);
    await submit(distributor, [StellarSdk.Operation.payment({ destination: h.publicKey(), asset, amount: String(amt) })]);
    holderKeys.push(h.publicKey());
    await sleep(500);
  }
  return { code, issuer: issuer.publicKey(), distributor: distributor.publicKey(), holders: holderKeys, tx: hashes };
}

(async () => {
  const F = StellarSdk.AuthRevocableFlag | StellarSdk.AuthClawbackEnabledFlag;
  console.log('creating risky asset...');
  const risky = await makeAsset({ code: 'RISKYDEMO', flags: F, holders: [100, 50] });
  console.log('risky', risky.issuer, risky.tx);
  console.log('creating safe asset...');
  const safe = await makeAsset({ code: 'SAFEDEMO', flags: StellarSdk.AuthImmutableFlag, holders: [150000, 150000, 150000, 150000, 150000] });
  console.log('safe', safe.issuer, safe.tx);
  const out = { network: 'testnet', created: new Date().toISOString(), risky, safe };
  fs.writeFileSync(path.join(__dirname, '..', 'demo.json'), JSON.stringify(out, null, 2));
  console.log('wrote demo.json');
})().catch(e => { console.error(e.response?.data?.extras || e); process.exit(1); });
