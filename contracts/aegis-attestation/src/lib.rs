//! Aegis Attestation Registry — Soroban contract.
//!
//! Aegis (https://aegisxlm.pages.dev) screens Stellar asset issuers and
//! produces a transparent 0–100 risk score. This contract records those
//! screening results on-chain as attestations, so anyone can later verify
//! what score Aegis published for an asset, who recorded it, and when —
//! the record cannot be quietly edited afterwards.
//!
//! An attestation is a claim by its screener, not a guarantee of safety.
//! Always verify the issuer through official channels before trusting an
//! asset.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, Address,
    Env, String, Symbol, Vec,
};

/// One screening attestation.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Attestation {
    /// Asset code that was screened, e.g. "RISKYDEMO".
    pub asset_code: String,
    /// Issuer account of the asset (G... address).
    pub issuer: Address,
    /// Aegis risk score, 0 (lowest risk) to 100 (highest risk).
    pub score: u32,
    /// Verdict label, e.g. "HIGH", "MEDIUM", "LOW".
    pub verdict: String,
    /// Account that performed and recorded the screening.
    pub screener: Address,
    /// Ledger timestamp when the attestation was recorded.
    pub recorded_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    /// Latest attestation per (asset_code, issuer).
    Latest(String, Address),
    /// Total number of attestations ever recorded.
    Count,
    /// Most recent attestations, newest last, capped at MAX_RECENT.
    Recent,
}

const MAX_RECENT: u32 = 20;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// Score must be within 0..=100.
    InvalidScore = 1,
}

#[contractevent(topics = ["attested"])]
#[derive(Clone, Debug, PartialEq)]
pub struct Attested {
    #[topic]
    pub asset_code: String,
    #[topic]
    pub issuer: Address,
    pub score: u32,
    pub verdict: String,
    pub screener: Address,
    pub recorded_at: u64,
}

#[contract]
pub struct AegisAttestation;

#[contractimpl]
impl AegisAttestation {
    /// Record a screening attestation. The screener must authorize.
    ///
    /// Overwrites the latest attestation for the same (asset_code, issuer)
    /// pair; every record is also emitted as an event and appended to the
    /// recent list, so history remains auditable.
    pub fn record_attestation(
        env: Env,
        asset_code: String,
        issuer: Address,
        score: u32,
        verdict: String,
        screener: Address,
    ) -> Result<Attestation, Error> {
        screener.require_auth();
        if score > 100 {
            return Err(Error::InvalidScore);
        }

        let attestation = Attestation {
            asset_code: asset_code.clone(),
            issuer: issuer.clone(),
            score,
            verdict: verdict.clone(),
            screener: screener.clone(),
            recorded_at: env.ledger().timestamp(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::Latest(asset_code.clone(), issuer.clone()), &attestation);

        let count: u64 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        env.storage().instance().set(&DataKey::Count, &(count + 1));

        let mut recent: Vec<Attestation> = env
            .storage()
            .instance()
            .get(&DataKey::Recent)
            .unwrap_or_else(|| Vec::new(&env));
        recent.push_back(attestation.clone());
        while recent.len() > MAX_RECENT {
            recent.remove(0);
        }
        env.storage().instance().set(&DataKey::Recent, &recent);

        Attested {
            asset_code,
            issuer,
            score,
            verdict,
            screener,
            recorded_at: attestation.recorded_at,
        }
        .publish(&env);

        Ok(attestation)
    }

    /// Latest attestation for an (asset_code, issuer) pair, if any.
    pub fn get_attestation(env: Env, asset_code: String, issuer: Address) -> Option<Attestation> {
        env.storage()
            .persistent()
            .get(&DataKey::Latest(asset_code, issuer))
    }

    /// Total number of attestations ever recorded.
    pub fn count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    /// Most recent attestations (newest last), capped at 20.
    pub fn recent(env: Env) -> Vec<Attestation> {
        env.storage()
            .instance()
            .get(&DataKey::Recent)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Contract version marker.
    pub fn version(_env: Env) -> Symbol {
        symbol_short!("v0_1_0")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};

    fn setup() -> (Env, AegisAttestationClient<'static>, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);
        let contract_id = env.register(AegisAttestation, ());
        let client = AegisAttestationClient::new(&env, &contract_id);
        let issuer = Address::generate(&env);
        let screener = Address::generate(&env);
        (env, client, issuer, screener)
    }

    #[test]
    fn records_and_reads_back() {
        let (env, client, issuer, screener) = setup();
        let recorded = client.record_attestation(
            &String::from_str(&env, "RISKYDEMO"),
            &issuer,
            &97,
            &String::from_str(&env, "HIGH"),
            &screener,
        );
        assert_eq!(recorded.score, 97);
        assert_eq!(recorded.recorded_at, 1_700_000_000);

        let fetched = client
            .get_attestation(&String::from_str(&env, "RISKYDEMO"), &issuer)
            .expect("attestation must exist");
        assert_eq!(fetched, recorded);
        assert_eq!(client.count(), 1);
        assert_eq!(client.recent().len(), 1);
    }

    #[test]
    fn missing_attestation_is_none() {
        let (env, client, issuer, _screener) = setup();
        assert!(client
            .get_attestation(&String::from_str(&env, "NOPE"), &issuer)
            .is_none());
        assert_eq!(client.count(), 0);
    }

    #[test]
    fn rejects_score_over_100() {
        let (env, client, issuer, screener) = setup();
        let result = client.try_record_attestation(
            &String::from_str(&env, "RISKYDEMO"),
            &issuer,
            &101,
            &String::from_str(&env, "HIGH"),
            &screener,
        );
        assert!(result.is_err());
        assert_eq!(client.count(), 0);
    }

    #[test]
    fn latest_overwrites_and_recent_is_capped() {
        let (env, client, issuer, screener) = setup();
        for score in 0..25u32 {
            client.record_attestation(
                &String::from_str(&env, "SAFEDEMO"),
                &issuer,
                &score,
                &String::from_str(&env, "LOW"),
                &screener,
            );
        }
        let latest = client
            .get_attestation(&String::from_str(&env, "SAFEDEMO"), &issuer)
            .unwrap();
        assert_eq!(latest.score, 24);
        assert_eq!(client.count(), 25);
        assert_eq!(client.recent().len(), MAX_RECENT);
    }
}
