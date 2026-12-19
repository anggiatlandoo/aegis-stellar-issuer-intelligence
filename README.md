# Aegis — Stellar Issuer Threat Intelligence

![Aegis hero — rotating golden globe](panels/panel-0-hero.gif)

*Issuer powers, holder concentration and identity verification for Stellar assets, scored with on-chain evidence.*

Built for **Stellar Hacks: Full Orbit** (DoraHacks, submissions close 29 Dec 2026 20:00 UTC).

**Live demo:** https://aegisxlm.pages.dev

## Demo

![Aegis scores panel](panels/panel-1-scores.gif)

▶ [Watch the 103-second narrated demo video](https://aegisxlm.pages.dev/demo.mp4) — RISKYDEMO (97/100 HIGH),
SAFEDEMO (12/100 LOW) and mainnet USDC (15/100 LOW), screened live from Horizon data.

Anyone can issue a Stellar asset with a familiar-looking code. The code proves nothing —
what matters is the **issuer account**: what powers it kept over holders, how concentrated
the supply is, and whether it identifies itself. This tool reads that public on-chain data
from Horizon and explains it in plain language, with a clickable evidence link for every
finding.

## What it checks

- **Issuer powers (flags):** `AUTH_CLAWBACK_ENABLED` (issuer can take your balance back),
  `AUTH_REVOCABLE` (issuer can freeze your trustline), `AUTH_REQUIRED` (issuer must approve
  holders), `AUTH_IMMUTABLE` (flags locked forever — a good sign), and the often-missed
  case where no dangerous flag is set *yet* but the issuer could enable one later.
- **Distribution:** total supply, trustline/holder count, largest-holder and top-5 supply
  concentration (with an explicit caveat when Horizon sampling limits the calculation).
- **Issuer identity:** home domain declaration and whether
  `https://<domain>/.well-known/stellar.toml` is reachable.
- **Issuer activity:** most recent issuer transaction and how long the issuer has been idle.
- **Composite risk score** (0–100) with transparent per-finding point values shown in the UI.

Works on **testnet and mainnet** (selectable). Read-only: no keys are requested or stored.

## How to run

No build step. Either:

```bash
# Option A: just open the file
open index.html        # or double-click it

# Option B: serve it
npx serve .
```

Then click one of the built-in testnet demo buttons, or enter any asset code + issuer.

## Testnet demo assets (on-chain proof)

Two disposable testnet assets were issued specifically so judges can watch the screener
catch a dangerous configuration and clear a safer one. Accounts were funded with Friendbot;
keys were generated for this demo only and discarded.

### RISKYDEMO — revocable + clawback enabled, supply concentrated
- Issuer: `GAALJZNZBAVOZVKXHXFTDGEJTARPG4R2JE5ADAOCKBBSHJAL4NETQC7Z`
- Set flags tx: `74948563ba1d1039beaab28d9dd7681748a9d8546b4e52986e4bfb1a99a1bfad`
- Distributor trustline tx: `511e138376177a6f103dfcf859ef4d1deb8e43eda680a84c12940de2b2e140ce`
- Issuance tx (1,000,000 RISKYDEMO): `d961e39d298e4506adf799da14c96d49cd32a238112e0c86b7232241c58d293c`
- Screener result: **97 / 100 (HIGH)** — clawback, freeze power, 3 trustlines,
  one account holding ~100% of supply, no home domain.

### SAFEDEMO — flags immutable, supply spread across holders
- Issuer: `GBDTKTXUZMC4P372SCO7OCEGBAFXZIC55IALNAYN7LPJOPNXU6LOC3ZF`
- Set flags tx: `1e7322b25b06b042412de4cfd2ff56bfcca58113b6230a3cadae2b955b54f94c`
- Distributor trustline tx: `04a31032195869497e3896c8ed82dabceefa532d18e8c6103be1507470683324`
- Issuance tx (1,000,000 SAFEDEMO): `d1dd89ab22ec55933a69c3afbe6aace486fb156904622a49e293ea1e7922c0d4`
- Screener result: **12 / 100 (LOW)** — immutable flags credited; remaining points are
  only because a fresh demo asset has few holders and no home domain.

Verify any hash at `https://stellar.expert/explorer/testnet/tx/<hash>`.

As a mainnet sanity check, Circle's USDC
(`USDC` / `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) scores
**15 / 100 (LOW)**: revocable flag (+20) offset by a reachable `circle.com`
stellar.toml (−5; contents not verified). Its ~2.65M trustlines at test time
add 0 points — context only.

## Architecture

```
index.html          UI shell (English), golden-globe hero, ON-CHAIN EVIDENCE strip
style.css           styling, light/dark aware
app.js              Horizon fetching + pure analyze() scoring + DOM rendering
demo-data.js        demo asset code/issuer pairs for the one-click buttons
demo.json           full demo record: issuers, distributors, holders, tx hashes
1000130008.jpg      rotating golden globe hero artwork
panels/             animated GIF panels (scores / how it works / attestation)
demo.mp4            103-second narrated demo video (full-frame 16:9)
scripts/
  create-demo-assets.js   recreates fresh testnet demo assets via Friendbot
  test-screener.js        runs the scorer in Node against demo + mainnet USDC
```

`analyze()` is a pure function separated from the DOM, so the exact scoring logic the
browser runs can be tested headlessly:

```bash
npm install
npm test   # node scripts/test-screener.js
```

Horizon endpoints used: `/assets`, `/accounts/{issuer}`, `/accounts?asset=CODE:ISSUER`,
`/accounts/{issuer}/transactions` on `horizon-testnet.stellar.org` / `horizon.stellar.org`.

## Disclaimer

This tool surfaces public on-chain facts and simple heuristics. It is **not investment
advice, not an audit, and not a guarantee of safety**. A clean report does not mean an
asset is safe; a flagged asset is not proof of fraud (regulated stablecoin issuers, for
example, legitimately keep revocable flags). Always verify the issuer through official
channels before trusting any asset.

## On-chain attestation registry (Soroban, Rust)

Screening results can be anchored on-chain in the **Aegis attestation registry**,
a Soroban smart contract written in Rust (`contracts/aegis-attestation/`).
It records who claimed which score for which asset and issuer, and when —
anyone can read it back and verify. It proves the claim and its timestamp,
not the truth of the claim; the screening itself stays transparent above.

- Contract (testnet): [`CBC5YQ5W5ICJIRJTOXO56XVWI76OQNQMFDFXBVEU6PLIVPVCDKDXHDEC`](https://stellar.expert/explorer/testnet/contract/CBC5YQ5W5ICJIRJTOXO56XVWI76OQNQMFDFXBVEU6PLIVPVCDKDXHDEC)
- RISKYDEMO 97/100 HIGH attestation: [`10e3d46840bc92da39b2645eb99005a038f627886d3fce76fad242eb07c86a04`](https://stellar.expert/explorer/testnet/tx/10e3d46840bc92da39b2645eb99005a038f627886d3fce76fad242eb07c86a04)
- SAFEDEMO 12/100 LOW attestation: [`88bbe101b72d8227540d15587e27ce28d34ef49a1bad462a5472c812ab877f0d`](https://stellar.expert/explorer/testnet/tx/88bbe101b72d8227540d15587e27ce28d34ef49a1bad462a5472c812ab877f0d)
- USDC 15/100 LOW attestation (mainnet asset, recorded in this testnet registry): [`769e3f4624851bc28be08cf450227c9eba7aaa78ba30809214278bf67f35c154`](https://stellar.expert/explorer/testnet/tx/769e3f4624851bc28be08cf450227c9eba7aaa78ba30809214278bf67f35c154)

Contract functions: `record_attestation` (screener-authenticated, score capped
at 100), `get_attestation`, `recent`, `count`, `version`. Unit tests: 4/4 passing.
