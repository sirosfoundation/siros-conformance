# CLI-wallet OIDF conformance results — 2026-12-07

**The full wallet plans green against the CLI wallet — all eight
variants, and the CS-12 reconciliation rerun.** The occasion:
issuer-core v0.8.0 landed (PR #67, the TS12 publication surface,
issues #64–#66 closed), and this profile's rerun is the external
oracle the acceptance shape names. The verdict: **no wire drift** —
the wallet's HTTP traffic satisfies every applicable module of every
variant, its device key registered per run (the private half never
leaves the WSCD).

| plan / variant | modules |
|---|---|
| `oid4vci` pre-authorized_code immediate | 4/4 |
| `oid4vci` pre-authorized_code deferred | 4/4 |
| `oid4vci` authorization_code immediate | 4/4 |
| `oid4vci` authorization_code deferred | 4/4 |
| `oid4vp` plain_vp / direct_post | 16/16 |
| `oid4vp` plain_vp / direct_post.jwt | 17/17 |
| `oid4vp` iso_mdl (the mdoc format, the suite-issued PID mdoc) | 16/16 |
| `oid4vp` HAIP (the anchor: the suite's own issuer chain) | 21/21 |

## What this run adds over the 2026-12-06 record

- **The mdoc and HAIP variants** — the OID4VP plan's remaining
  profiles, both with SUITE-ISSUED credentials (no harness-minted
  fixtures): the mdoc pre-load runs the suite's own OID4VCI plan in
  its `mdoc` format (the DCQL asks the doctype the suite mints); the
  HAIP anchor (HAIP-6.1) is the suite's own issuer chain, the
  credential's x5c trimmed to the leaf — the deployment's own choice.
- **The suite's mdoc CRL leg fixed**: `FINTECHLABS_BASE_HTTP_URL`
  points at the suite's own plain port — the plain-http CRLDP the
  suite bakes into its DS certificates answers from itself (unset,
  the suite fetches http on the TLS port: a 400 on every positive
  module).
- **The headless browser posture**: the system opener is OFF in the
  conformance profile (`open_authorization_browser = false` in the
  wallet's config) — every browser leg (the authorize redirect, the
  §8.2 fragment dance) drives over plain HTTP with a headless-
  chromium fallback; no tabs on anyone's desktop browser.
- **The wallet's confirmed erase** between the VP variants: each
  variant's pre-load is the store's only credential — the match's
  selection unambiguous.
- **The HAIP object-member module** ends WARNING, inherently: the
  most preferred claim_set asks `place_of_birth.locality`, the
  suite's own PID carries only `place_of_birth.country` — no wallet
  holding the suite's credential can satisfy it (the mini-wallet
  passed with its own minted PID carrying all members). WARNING
  counts as passed-with-note, the suite's own verdict vocabulary.

## The reconciliation note

One deferred-variant module in the first pass was interrupted by an
**alias conflict from a colliding orphaned harness runner** — a
harness launch bug of this session's own (a killed shell left its
children running), not a wallet or a wire issue: the suite's own log
shows the wallet's traffic complete and correct ("Detected completed
resource endpoint call"). The clean rerun is green, and its summary
is the one this record carries.

## The published run

- **The run's page**:
  <https://conformance.siros.org/runs/cli-wallet-2026-12-07/>
- **The site's index**: <https://conformance.siros.org/> — the
  `cli-wallet` / `cli-wallet-vp` profiles beside the mini-wallet's,
  the issuer-core's and the verifier-core's.

## Run it

`make up-cli-wallet && make test-cli-wallet` (from the
siros-wallet-cli checkout: `cargo build -p siros-walletd && \
./target/debug/siros-walletd --config conformance/walletd.toml &`).
The profile is CI'd: `.github/workflows/cli-wallet.yml`.
