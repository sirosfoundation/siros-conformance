# CLI-wallet OIDF conformance results — 2026-12-06

**The OIDF wallet plans green against the CLI wallet** — the family's
fourth harness. `siros-walletd` runs on the host (the deb's deployment
model) and the spec drives it through the same control API the
`siros-wallet` binary drives: the offers POST to `/issue`, the asks
answered over the real SSE + answer routes, the presentations started
with `/present`, the authorization-code redirect landing on the
service's own `/cb`. No auto-consent hack — the engine's asks are real
and the harness answers them through the API the CLI uses.

**The wallet's own key, registered per run.** The suite's plan config
carries the wallet's device JWK (fetched from `/device` before the plan
is created) — the `private_key_jwt` client auth and the OID4VCI proofs
sign with the key the WSCD holds; the private half never leaves it.
The device key is per-boot by design (the fresh-key discipline), so
the registration is per-run — exactly the OIDF suite's own model (the
plan config registers the client).

## The OID4VCI wallet plan — `oid4vci-1_0-wallet-test-plan`

All four grant variants of the agreed plan passed every applicable
module:

| module | pre-auth imm. | pre-auth def. | auth-code imm. | auth-code def. |
|---|---|---|---|---|
| `oid4vci-1_0-wallet-test-credential-issuance` | PASSED | PASSED | PASSED | PASSED |
| `oid4vci-1_0-wallet-test-credential-issuance-notification` | SKIPPED | SKIPPED | SKIPPED | SKIPPED |
| `oid4vci-1_0-wallet-happy-path-with-scopes-without-authorization-details-in-token-response` | PASSED | PASSED | PASSED | PASSED |
| `oid4vci-1_0-wallet-test-batch-credential-issuance` | PASSED | PASSED | PASSED | PASSED |

(the notification module is skipped by the suite for the agreed
variant set — the same shape the mini-wallet's runs hold.)

## The OID4VP wallet plan — `oid4vp-1final-wallet-test-plan`

The wallet holds a credential first — pre-loaded through the suite's
own OID4VCI test issuer (one issuance module, the same driver), the
suite-issued PID (vct `urn:eudi:pid:1`) landing in the wallet's sealed
store bound to its device key, admitted by the presentation's chain
gate through the profile's trust-store fixture (the suite's own Test
CA chain). Both response-mode variants of the agreed plain_vp profile
passed every applicable module:

| module | direct_post | direct_post.jwt |
|---|---|---|
| `oid4vp-1final-wallet-happy-flow` | PASSED | PASSED |
| `oid4vp-1final-wallet-alternate-happy-flow` | PASSED | PASSED |
| `oid4vp-1final-wallet-request-uri-method-post` | SKIPPED | SKIPPED |
| `oid4vp-1final-wallet-ignores-unusable-encryption-key` | — | PASSED |
| `oid4vp-1final-wallet-fewer-claims-than-available` | PASSED | PASSED |
| `oid4vp-1final-wallet-optional-credential-set` | PASSED | PASSED |
| `oid4vp-1final-wallet-no-claims-in-dcql-query` | PASSED | PASSED |
| the 8 negative tests | REVIEW | REVIEW |

**REVIEW is the negative modules' expected outcome**: the wallet
correctly refused each invalid request (each refusal reason verified
in the flow detail — the bad request-object signature, the
missing/wrong `typ`, the mismatched `client_id`, the `redirect_uri`
with direct_post, the missing nonce, the unrecognized client_id
prefix, the unknown transaction-data type, the claim the credential
does not carry), and the suite's placeholder evidence completed them.
`request-uri-method-post` is skipped by the suite — the agreed variant
does not exercise it.

**OID4VP §8.2's fragment, headless**: the `alternate-happy-flow`'s
direct_post answer returns a `redirect_uri` whose response code rides
the URL fragment — the suite's callback page reads `location.hash`
and POSTs it to the page's own `/implicit/<id>` endpoint. The harness
replays the page's act exactly (the wallet's `open_authorization`
notice carries the URL on the ask stream; the harness submits the
fragment) — the same leg the mini-wallet's real browser performs.

## The published run

- **The run's page**: <https://conformance.siros.org/runs/cli-wallet-2026-12-06/>
- **The site's index**: <https://conformance.siros.org/> — the
  `cli-wallet` / `cli-wallet-vp` profiles beside the mini-wallet's,
  the issuer-core's and the verifier-core's.

## The profile

- `compose/cli-wallet.yml` — the overlay: wallet-frontend and
  wallet-backend disabled, the suite's nginx serving a properly SAN'd
  locally-CA'd cert (the native rustls client verifies, no
  `ignoreHTTPSErrors`), the PDP proxy rebuilt (the backend's
  `/v1/evaluate` route shape in front of the stack's go-trust-allow —
  this profile has no wallet-backend, and the engine's PDP speaks the
  backend's contract).
- `specs/conformance/cli-wallet.spec.ts` — the OID4VCI driver.
- `specs/conformance/cli-wallet-vp.spec.ts` — the OID4VP driver (the
  pre-load through the suite's own test issuer, then the plan's
  modules through `/present`).
- The wallet side: `siros-wallet-cli`'s `conformance/walletd.toml` +
  `conformance/trust-store.json` (the OIDF conformance profile of the
  service), started with
  `./target/debug/siros-walletd --config conformance/walletd.toml &`.

Run it: `make up-cli-wallet && make test-cli-wallet` (from the
siros-wallet-cli checkout: `cargo build -p siros-walletd && \
./target/debug/siros-walletd --config conformance/walletd.toml &`).
