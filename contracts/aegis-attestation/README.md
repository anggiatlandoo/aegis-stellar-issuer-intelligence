# Aegis Attestation Registry (Soroban)

A small Soroban (Rust) contract that records Aegis screening results
on-chain. [Aegis](https://aegisxlm.pages.dev) screens Stellar asset
issuers and produces a transparent 0–100 risk score; this registry makes
each published score verifiable after the fact — what was scored, by
whom, and when — in a record that cannot be quietly edited.

An attestation is a claim by its screener, not a guarantee of safety.
Always verify the issuer through official channels before trusting an
asset.

## Live on testnet

- **Contract:** `CBC5YQ5W5ICJIRJTOXO56XVWI76OQNQMFDFXBVEU6PLIVPVCDKDXHDEC`
  ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CBC5YQ5W5ICJIRJTOXO56XVWI76OQNQMFDFXBVEU6PLIVPVCDKDXHDEC))
- **WASM hash:** `2ed8951ee32e1b095afbefeb0846394b017d89fdbd56d53bc3ddfcf38a235cae`
- **Deployer / screener:** `GBCOLJGFWFLWZ3OFHWAWZDOCRSIVD72NIKIVVWTWUHCY4KQLDQBA2TZL`
  (disposable Friendbot-funded testnet account)

Recorded attestations (testnet transactions):

| Asset | Score | Verdict | Transaction |
| --- | --- | --- | --- |
| RISKYDEMO (testnet) | 97/100 | HIGH | `10e3d46840bc92da39b2645eb99005a038f627886d3fce76fad242eb07c86a04` |
| SAFEDEMO (testnet) | 12/100 | LOW | `88bbe101b72d8227540d15587e27ce28d34ef49a1bad462a5472c812ab877f0d` |
| USDC (Circle, mainnet asset; attestation recorded on this testnet registry) | 15/100 | LOW | `769e3f4624851bc28be08cf450227c9eba7aaa78ba30809214278bf67f35c154` |

Verify any transaction at `https://stellar.expert/explorer/testnet/tx/<hash>`.

## Interface

```rust
record_attestation(asset_code: String, issuer: Address, score: u32,
                   verdict: String, screener: Address) -> Attestation
get_attestation(asset_code: String, issuer: Address) -> Option<Attestation>
count() -> u64
recent() -> Vec<Attestation>   // newest last, capped at 20
version() -> Symbol            // "v0_1_0"
```

- `record_attestation` requires the screener's authorization
  (`require_auth`), rejects scores above 100, stores the latest
  attestation per (asset_code, issuer) in persistent storage, appends to
  a capped recent list, and emits an `attested` event.
- `Attestation` = { asset_code, issuer, score, verdict, screener,
  recorded_at } where `recorded_at` is the ledger timestamp.

## Build & test

```bash
cargo test                 # 4 unit tests
stellar contract build     # WASM (5.3 KB) in target/wasm32v1-none/release/
```

Built with soroban-sdk 25.3.2, Rust stable, Stellar CLI 30.1.0.

## Redeploy

`scripts/deploy-testnet.js` uploads the WASM, creates the contract, and
records the three demo attestations using a Friendbot-funded testnet
identity. Set `AEGIS_CONTRACT_ID` to skip deployment and only record/read
against an existing contract.

## Honest limitations

- Anyone can record an attestation about any asset; the registry proves
  who claimed what and when, not that the claim is correct. Trust comes
  from the screener's published methodology (Aegis shows every point).
- Testnet only for now; the USDC attestation refers to the mainnet asset
  but lives in this testnet registry.
- Latest-per-asset storage overwrites; full history is in events and the
  capped recent list.
