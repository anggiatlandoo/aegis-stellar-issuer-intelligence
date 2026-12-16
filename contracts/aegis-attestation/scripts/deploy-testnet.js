// Deploy Aegis Attestation Registry to Stellar testnet and record the
// three demo attestations. Uses the disposable Friendbot-funded identity
// created by the Stellar CLI (secret read from its config, never printed).
const fs = require('fs');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');

const RPC_URL = 'https://soroban-testnet.stellar.org';
const PASSPHRASE = StellarSdk.Networks.TESTNET;
const WASM_PATH = path.join(__dirname, '..', 'target', 'wasm32v1-none', 'release', 'aegis_attestation.wasm');

const { execSync } = require('child_process');
const secret = execSync(
  `${process.env.HOME}/workspace/tools/stellar keys show aegis-deployer`,
  { encoding: 'utf8' }
).trim().split(/\s+/).pop();
const keypair = StellarSdk.Keypair.fromSecret(secret);
const server = new StellarSdk.rpc.Server(RPC_URL);

async function submit(tx, label) {
  const sim = await server.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label} simulation failed: ${sim.error}`);
  }
  const prepared = StellarSdk.rpc.assembleTransaction(tx, sim).build();
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`${label} send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  let result = await server.getTransaction(sent.hash);
  for (let i = 0; i < 30 && result.status === 'NOT_FOUND'; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== 'SUCCESS') {
    throw new Error(`${label} tx ${sent.hash} status ${result.status}`);
  }
  console.log(`${label}: ${sent.hash}`);
  return { hash: sent.hash, result };
}

async function buildTx(operation) {
  const account = await server.getAccount(keypair.publicKey());
  return new StellarSdk.TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
}

(async () => {
  console.log('deployer:', keypair.publicKey());
  if (process.env.AEGIS_CONTRACT_ID) {
    await recordAndRead(process.env.AEGIS_CONTRACT_ID);
    return;
  }
  const wasm = fs.readFileSync(WASM_PATH);

  // 1. Upload WASM
  const uploadTx = await buildTx(StellarSdk.Operation.uploadContractWasm({ wasm }));
  const upload = await submit(uploadTx, 'upload wasm');
  const wasmHash = Buffer.from(StellarSdk.scValToNative(upload.result.returnValue)).toString('hex');
  console.log('wasm hash:', wasmHash);

  // 2. Create contract instance
  const salt = StellarSdk.hash(Buffer.from('aegis-attestation-v0.1.0'));
  const createTx = await buildTx(
    StellarSdk.Operation.createCustomContract({
      address: StellarSdk.Address.fromString(keypair.publicKey()),
      wasmHash: Buffer.from(wasmHash, 'hex'),
      salt,
    })
  );
  const create = await submit(createTx, 'create contract');
  const contractAddress = StellarSdk.scValToNative(create.result.returnValue);
  console.log('contract ID:', contractAddress);

  await recordAndRead(contractAddress);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});

async function recordAndRead(contractAddress) {
  const contract = new StellarSdk.Contract(contractAddress);
  const screener = StellarSdk.Address.fromString(keypair.publicKey());

  // 3. Record the three demo attestations
  const attestations = [
    ['RISKYDEMO', 'GAALJZNZBAVOZVKXHXFTDGEJTARPG4R2JE5ADAOCKBBSHJAL4NETQC7Z', 97, 'HIGH'],
    ['SAFEDEMO', 'GBDTKTXUZMC4P372SCO7OCEGBAFXZIC55IALNAYN7LPJOPNXU6LOC3ZF', 12, 'LOW'],
    // Circle USDC is a mainnet asset; the attestation about it is recorded
    // in this testnet registry for demonstration.
    ['USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', 15, 'LOW'],
  ];
  for (const [code, issuer, score, verdict] of attestations) {
    const tx = await buildTx(
      contract.call(
        'record_attestation',
        StellarSdk.nativeToScVal(code, { type: 'string' }),
        StellarSdk.Address.fromString(issuer).toScVal(),
        StellarSdk.nativeToScVal(score, { type: 'u32' }),
        StellarSdk.nativeToScVal(verdict, { type: 'string' }),
        screener.toScVal()
      )
    );
    await submit(tx, `record ${code}`);
  }

  // 4. Read back (simulation only, no fee)
  for (const [code, issuer] of attestations) {
    const tx = await buildTx(
      contract.call(
        'get_attestation',
        StellarSdk.nativeToScVal(code, { type: 'string' }),
        StellarSdk.Address.fromString(issuer).toScVal()
      )
    );
    const sim = await server.simulateTransaction(tx);
    const value = StellarSdk.scValToNative(sim.result.retval);
    console.log(`read ${code}:`, JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  }
  const countTx = await buildTx(contract.call('count'));
  const countSim = await server.simulateTransaction(countTx);
  console.log('count:', StellarSdk.scValToNative(countSim.result.retval).toString());
}
