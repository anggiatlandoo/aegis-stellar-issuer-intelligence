const { screen } = require('../app.js');
const demo = require('../demo.json');
(async () => {
  for (const [net, code, issuer, label] of [
    ['testnet', demo.risky.code, demo.risky.issuer, 'RISKY demo'],
    ['testnet', demo.safe.code, demo.safe.issuer, 'SAFE demo'],
    ['mainnet', 'USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', 'Mainnet USDC (Circle)'],
  ]) {
    const { result } = await screen(net, code, issuer);
    console.log(`\n=== ${label}: score ${result.score} (${result.band}) ===`);
    console.log('stats:', JSON.stringify(result.stats));
    result.findings.forEach(f => console.log(` [${f.level}] ${f.title} (${f.points})`));
  }
})().catch(e => { console.error(e); process.exit(1); });
