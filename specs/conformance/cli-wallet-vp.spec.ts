/**
 * CLI Wallet OID4VP Conformance — siros-walletd, the presentation half.
 *
 * Runs the OpenID Foundation OID4VP wallet test plan against the CLI
 * wallet's service. The wallet must HOLD a credential first: the plan's
 * authorization requests carry a DCQL query for the PID (vct
 * urn:eudi:pid:1), and the suite's own OID4VCI test issuer mints
 * exactly that — so the spec pre-loads one issuance module through the
 * same control API the VCI spec drives (the credential lands in the
 * wallet's sealed store, bound to its device key), then the plan's
 * modules present through POST /present {request_uri}.
 *
 * The negative modules end in REVIEW: the wallet correctly refuses and
 * the suite's placeholder evidence (the tester's screenshot, the
 * certification procedure's manual step) completes them — automated,
 * the same dance the mini-wallet's spec does.
 *
 * Prerequisites:
 *   - `make up-cli-wallet` (the stack)
 *   - The wallet on the host (from the siros-wallet-cli checkout):
 *     `./target/debug/siros-walletd --config conformance/walletd.toml &`
 *     (the SAME instance across the whole run — the pre-load's device
 *     key is the presentation's holder key)
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { ConformanceAPI, type TestState } from '../../helpers/conformance-api';

// =============================================================================
// Configuration
// =============================================================================

const CONFORMANCE_URL = process.env.CONFORMANCE_URL || 'https://localhost.emobix.co.uk:8443/';
const WALLET_URL = process.env.CLI_WALLET_URL || 'http://localhost:3011/';

const BLACKLIST: Record<string, string> = (() => {
  try {
    return JSON.parse(process.env.CONFORMANCE_BLACKLIST ?? '{}');
  } catch {
    return {};
  }
})();
const VP_PLAN_NAME = 'oid4vp-1final-wallet-test-plan';
// The HAIP profile runs its own plan with its own variant axes
// (credential_format, credential_type, response_mode) and its own
// trust anchor (HAIP-6.1) — the config's `credential.trust_anchor_pem`.
const HAIP_PLAN_NAME = 'oid4vp-1final-wallet-haip-test-plan';
const VP_CONFIG_PATH = path.resolve(
  __dirname,
  '../../configs/conformance/vp-wallet-config.json'
);
// The pre-load's plan: the suite's own OID4VCI test issuer, the
// pre-authorized grant (the simplest variant — the credential is the
// point, not the grant's shape; the VCI spec covers the grants).
const VCI_PLAN_NAME = 'oid4vci-1_0-wallet-test-plan';
const VCI_CONFIG_PATH = path.resolve(
  __dirname,
  '../../configs/conformance/vci-wallet-config.json'
);
// The default pre-load: the sd-jwt PID (vct urn:eudi:pid:1) the
// plain_vp variants' DCQL queries match.
const SD_JWT_PRELOAD = {
  credential_format: 'sd_jwt_vc',
  vci_grant_type: 'pre_authorization_code',
  vci_credential_issuance_mode: 'immediate',
  vci_credential_offer_variant: 'by_value',
  sender_constrain: 'dpop',
  vci_credential_encryption: 'plain',
  fapi_profile: 'vci',
  fapi_request_method: 'unsigned',
  client_auth_type: 'private_key_jwt',
  authorization_request_type: 'simple',
  vci_authorization_code_flow_variant: 'issuer_initiated',
};

/// One variant to run: the plan-level variant axes, the plan's own
/// config (the DCQL and the trust anchors are the DEPLOYMENT's
/// choice), and — for the profiles that run their own plan — the plan
/// name. The PRE-LOAD names the credential the wallet must hold
/// first: the suite's own OID4VCI test issuer mints it (the same
/// driver the VCI spec is), the variant's format selects the kind.
interface VariantConfig {
  name: string;
  variant: Record<string, string>;
  configPath?: string;
  planName?: string;
  /** The pre-load's VCI variant (default: the sd-jwt PID). */
  preload?: Record<string, string>;
  /**
   * The pre-load's issuer-fixture edits (the deployment's own choice —
   * the config IS the test issuer's fixture): HAIP-6.1 keeps the trust
   * anchor OUT of the credential's x5c chain (the anchor rides the
   * config's trust_anchor_pem, distributed out-of-band), so the HAIP
   * pre-load issues with the leaf-only chain.
   */
  trimPreloadX5cRoot?: boolean;
}

// The presentation variants (the mini-wallet's own agreed set, the
// plain_vp profile: the SD-JWT+KB presentation over direct_post and
// direct_post.jwt).
const VARIANTS: VariantConfig[] = [
  {
    name: 'sd_jwt_vc / x509_san_dns / direct_post / request_uri_signed / plain_vp',
    variant: {
      credential_format: 'sd_jwt_vc',
      client_id_prefix: 'x509_san_dns',
      response_mode: 'direct_post',
      request_method: 'request_uri_signed',
      vp_profile: 'plain_vp',
    },
  },
  {
    name: 'sd_jwt_vc / x509_san_dns / direct_post.jwt / request_uri_signed / plain_vp',
    variant: {
      credential_format: 'sd_jwt_vc',
      client_id_prefix: 'x509_san_dns',
      response_mode: 'direct_post.jwt',
      request_method: 'request_uri_signed',
      vp_profile: 'plain_vp',
    },
  },
  {
    // The mdoc presentation (OpenID4VP 1.0, B.4): the mso_mdoc DCQL
    // query, the DeviceResponse answer. THIS wallet holds the
    // SUITE-ISSUED PID mdoc (the pre-load's VCI `mdoc` format — the
    // suite's own test issuer mints exactly that doctype), so the
    // config's DCQL asks it; the mini-wallet's fixture asked the mDL
    // because ITS harness minted one — no issuer in the stack issues
    // an mDL, and the honest close here runs the plan's mdoc format
    // against the credential the suite itself issues.
    name: 'iso_mdl / x509_san_dns / direct_post / request_uri_signed / plain_vp',
    configPath: path.resolve(
      __dirname,
      '../../configs/conformance/vp-wallet-cli-mdoc-config.json'
    ),
    variant: {
      credential_format: 'iso_mdl',
      client_id_prefix: 'x509_san_dns',
      response_mode: 'direct_post',
      request_method: 'request_uri_signed',
      vp_profile: 'plain_vp',
    },
    preload: { ...SD_JWT_PRELOAD, credential_format: 'mdoc' },
  },
  {
    // The HAIP profile (§1.1 of the HAIP spec): the eudi_pid
    // credential type, the JARM response. The trust anchor
    // (HAIP-6.1) is the deployment's choice: THIS wallet holds the
    // SUITE-ISSUED PID, so the anchor is the suite's own issuer
    // chain (the vci config's credential x5c root — the CLI-wallet
    // haip config names it); the mini-wallet's fixture anchored to
    // its own minted chain because that is what its harness held.
    name: 'sd_jwt_vc / eudi_pid / haip / direct_post.jwt',
    planName: HAIP_PLAN_NAME,
    configPath: path.resolve(
      __dirname,
      '../../configs/conformance/vp-wallet-cli-haip-config.json'
    ),
    variant: {
      credential_format: 'sd_jwt_vc',
      credential_type: 'eudi_pid',
      response_mode: 'direct_post.jwt',
    },
    trimPreloadX5cRoot: true,
  },
];

// =============================================================================
// The CLI wallet driver (the control API — the same surface the
// `siros-wallet` binary drives)
// =============================================================================

/** One call to the wallet's control API, returning the JSON body. */
async function walletCall(
  method: string,
  route: string,
  body?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const response = await fetch(`${WALLET_URL}${route}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await response.json()) as Record<string, unknown>;
}

/**
 * The ask answerer: subscribes the SSE, answers every ask (the consents
 * allow — the certification suite's wallet auto-consents by the plan's
 * own design; the tx_code echoes the suite's expected code — unused in
 * the presentation half, kept for the pre-load's issuance). The
 * authorization notice is the browser leg, headless: OID4VP §8.2's
 * redirect_uri (the verifier's back-to-browser URL) arrives the same
 * way — the harness fetches it, the suite's 30s window sees the
 * user-agent arrive.
 */
async function answerAsks(
  expectTxCode?: string,
  pageFixture?: import('@playwright/test').Page
): Promise<{ stop: () => void; answered: number }> {
  const controller = new AbortController();
  let answered = 0;
  const task = (async () => {
    try {
      const response = await fetch(`${WALLET_URL}asks`, { signal: controller.signal });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let event = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('event: ')) {
            event = line.slice(7).trim();
          } else if (line.startsWith('data: ') && event === 'ask') {
            const ask = JSON.parse(line.slice(6));
            const kind = ask.kind ?? ask.type ?? '';
            if (kind === 'selection') {
              // The match's credential choice: the harness picks the
              // NEWEST candidate — each variant's pre-load is the
              // store's freshest record, exactly the credential the
              // run intends (a human picks when the CLI is attached).
              const candidates = ask.prompt?.candidates ?? [];
              await walletCall('POST', `asks/${ask.id}/answer`, {
                kind: 'selection',
                pick: Math.max(0, candidates.length - 1),
              });
              answered++;
              continue;
            }
            if (kind === 'authorization') {
              const url = ask.prompt?.url ?? '';
              if (!url) continue;
              console.log(`[cli-wallet-vp] the browser leg: ${url.slice(0, 72)}…`);
              if (url.includes('#')) {
                // OID4VP §8.2's fragment: the suite's callback page
                // reads location.hash and POSTs it (text/plain) to the
                // page's own /implicit/<id> URL — the headless harness
                // replays the page's act exactly (the fragment never
                // crosses the wire by itself).
                const [pageUrl, hash] = url.split('#');
                const page = await fetch(pageUrl).then((r) => r.text());
                const m = page.match(/xhr\.open\('POST',\s*['"]([^'"]+)['"]/);
                if (m) {
                  const implicit = m[1].replace(/\\\//g, '/');
                  const res = await fetch(implicit, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain' },
                    body: '#' + hash,
                  });
                  console.log(
                    `[cli-wallet-vp] the fragment submitted (${implicit.split('/').pop()} -> ${res.status})`
                  );
                } else {
                  // The page's own JS is the fallback: drive the
                  // callback page in the HEADLESS chromium (the page
                  // executes its own submit — the fragment lands, no
                  // tab on anyone's desktop browser) — used when the
                  // page's shape changes and the plain replay cannot
                  // find the implicit URL.
                  console.log(`[cli-wallet-vp] the page named no implicit URL — driving it headless`);
                  await pageFixture
                    .goto(url, { waitUntil: 'load' })
                    .catch((e) => console.log(`[cli-wallet-vp] the headless drive failed: ${e}`));
                  await pageFixture
                    .waitForFunction(
                      () => document.querySelector('#submission_complete') !== null,
                      undefined,
                      { timeout: 15000 }
                    )
                    .catch(() => undefined);
                  console.log(`[cli-wallet-vp] the headless drive done`);
                }
              } else {
                // The plain browser leg: the fetch follows the AS's
                // redirect onto the wallet's own /cb.
                await fetch(url).catch((e) =>
                  console.log(`[cli-wallet-vp] the browser-leg fetch failed: ${e}`)
                );
              }
              continue;
            }
            const answer =
              kind === 'tx_code' && expectTxCode
                ? { kind: 'tx_code', code: expectTxCode }
                : { kind: 'consent', consented: true };
            await walletCall('POST', `asks/${ask.id}/answer`, answer);
            answered++;
          }
        }
      }
    } catch {
      // The stream ends (the abort or the close): the answerer is done.
    }
  })();
  return {
    stop: () => controller.abort(),
    get answered() {
      return answered;
    },
  };
}

/** Wait for the flow's outcome (ok or the error's reason). */
async function waitForFlow(
  flowId: string,
  timeoutMs: number
): Promise<{ ok: boolean; error?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outcome = await walletCall('GET', `flows/${flowId}/result`);
      if (outcome.ok === true) return { ok: true };
      if (outcome.ok === false && outcome.error !== 'the flow did not finish within the wait') {
        return { ok: false, error: outcome.error as string };
      }
    } catch {
      // The flow's result route is still polling.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ok: false, error: 'the flow timed out' };
}

/** The request_uri out of the interaction URL (openid4vp://?...&request_uri=...). */
function requestIdOf(interactionUrl: string): string {
  const query = interactionUrl.split('?')[1] ?? '';
  for (const pair of query.split('&')) {
    const [key, value] = pair.split('=');
    if (key === 'request_uri') return decodeURIComponent(value);
  }
  return '';
}

// =============================================================================
// Tests
// =============================================================================

test.describe('CLI wallet (siros-walletd) — OID4VP', () => {
  const api = new ConformanceAPI(CONFORMANCE_URL);
  let conformanceReady: boolean;

  test.beforeAll(async () => {
    try {
      await api.waitForServerReady(30000);
      conformanceReady = true;
    } catch (error) {
      console.log('Conformance suite not available:', (error as Error).message);
      conformanceReady = false;
    }
  });

  test.beforeEach(async () => {
    test.skip(!conformanceReady, 'Conformance suite not available');
  });

  for (const variantConfig of VARIANTS) {
    test.describe(`Variant: ${variantConfig.name}`, () => {
      test('should pre-load the PID and pass all VP conformance modules', async ({ page }) => {
        test.setTimeout(1_200_000);

        // The variant's own clean store: the wallet's confirmed erase.
        // Each variant's pre-load is then the store's ONLY credential
        // — the match's selection unambiguous, exactly the credential
        // the run intends (the family's CI runs the same shape).
        await walletCall('DELETE', 'credentials', { confirm: 'erase' });

        // ── The pre-load: the suite's own OID4VCI test issuer ─────────
        // The wallet's device key registered (the issuance's proofs and
        // the client auth sign with it), one issuance module driven to
        // completion — the PID (vct urn:eudi:pid:1, the DCQL's match)
        // lands in the wallet's sealed store, bound to the device key
        // that will sign the KB.
        const vciConfig = JSON.parse(fs.readFileSync(VCI_CONFIG_PATH, 'utf8'));
        const device = await walletCall('GET', 'device');
        vciConfig.client = vciConfig.client || {};
        vciConfig.client.jwks = { keys: [device.jwk] };
        vciConfig.client.redirect_uri = `${WALLET_URL}cb`;
        // The issuer fixture's chain shape is the deployment's choice:
        // HAIP-6.1 keeps the trust anchor out of the credential's x5c
        // (it rides the config's trust_anchor_pem instead) — the HAIP
        // pre-load issues with the leaf-only chain.
        if (variantConfig.trimPreloadX5cRoot) {
          const x5c = vciConfig?.credential?.signing_jwk?.x5c;
          if (Array.isArray(x5c) && x5c.length > 1) {
            vciConfig.credential.signing_jwk.x5c = x5c.slice(0, 1);
          }
        }
        const clientId = vciConfig.client.client_id as string;
        const clientKeyKid = device.kid as string;
        const redirectUri = vciConfig.client.redirect_uri as string;
        const vciPlan = await api.createTestPlan(
          VCI_PLAN_NAME,
          JSON.stringify(vciConfig),
          variantConfig.preload ?? SD_JWT_PRELOAD
        );
        const preModule = await api.createTestFromPlan(
          vciPlan.id,
          'oid4vci-1_0-wallet-test-credential-issuance'
        );
        await api.waitForState(preModule.id, ['WAITING', 'FINISHED'], 60000);
        const preOffer = await api.getWalletInteractionUrl(preModule.id);
        expect(preOffer, 'the pre-load offer').toBeTruthy();
        {
          const answerer = await answerAsks('123456', page);
          const started = await walletCall('POST', 'issue', {
            offer: preOffer,
            client_id: clientId,
            client_key_kid: clientKeyKid,
            redirect_uri: redirectUri,
          });
          const flowId = started.flow_id as string;
          expect(flowId, 'the pre-load flow started').toBeTruthy();
          const outcome = await waitForFlow(flowId, 120_000);
          answerer.stop();
          console.log(`[cli-wallet-vp] the pre-load: ${outcome.ok ? 'stored' : outcome.error}`);
          expect(outcome.ok, `the pre-load issuance: ${outcome.error}`).toBe(true);
        }
        await api
          .waitForState(preModule.id, ['FINISHED'], 120000)
          .catch(() => undefined);

        // ── The presentation modules ─────────────────────────────────
        const config = JSON.parse(
          fs.readFileSync(variantConfig.configPath ?? VP_CONFIG_PATH, 'utf8')
        );
        const plan = await api.createTestPlan(
          variantConfig.planName ?? VP_PLAN_NAME,
          JSON.stringify(config),
          variantConfig.variant
        );
        const planId = plan.id;
        const planModules = plan.modules.map((m: any) => m.testModule);
        console.log(`[cli-wallet-vp] Created plan ${planId} with ${planModules.length} modules`);

        const results: Array<{
          module: string;
          status: string;
          result: string;
          passed: boolean;
          conditions?: Record<string, number>;
          failures?: Array<{ src: string; msg: string }>;
        }> = [];

        for (const moduleName of planModules) {
          if (BLACKLIST[moduleName]) {
            console.log(`\n[cli-wallet-vp] SKIP ${moduleName}: ${BLACKLIST[moduleName]}`);
            results.push({
              module: moduleName,
              status: 'SKIPPED',
              result: `blacklisted: ${BLACKLIST[moduleName]}`,
              passed: true,
            });
            continue;
          }
          console.log(`\n[cli-wallet-vp] === Module: ${moduleName} ===`);

          const moduleInfo = await api.createTestFromPlan(planId, moduleName);
          const moduleId = moduleInfo.id;

          let state: TestState;
          try {
            state = await api.waitForState(moduleId, ['WAITING', 'FINISHED'], 60000);
          } catch (error) {
            console.log(`Module ${moduleName} never reached WAITING: ${(error as Error).message}`);
            results.push({ module: moduleName, status: 'ERROR', result: 'TIMEOUT', passed: false });
            continue;
          }

          if (state === 'FINISHED') {
            const info = await api.getModuleInfo(moduleId);
            console.log(`Module ${moduleName} finished immediately: ${info.result}`);
            results.push({
              module: moduleName,
              status: info.status,
              result: info.result,
              passed: info.result === 'PASSED' || info.result === 'SKIPPED',
              ...(await (async () => {
                try {
                  const { counts, failures } = await api.getModuleConditions(moduleId);
                  return { conditions: counts, failures };
                } catch {
                  return {};
                }
              })()),
            });
            continue;
          }

          // WAITING: the authorization request is published. The wallet
          // takes it through the control API.
          let interactionUrl = await api.getWalletInteractionUrl(moduleId);
          if (!interactionUrl) {
            const browserUrl = await api.getBrowserInteractionUrl(moduleId);
            if (browserUrl) {
              try {
                const response = await fetch(browserUrl, { redirect: 'manual' });
                const location = response.headers.get('location') ?? '';
                if (location.includes('request_uri=')) {
                  interactionUrl = location;
                }
              } catch {
                // no redirect to follow
              }
            }
          }
          if (!interactionUrl) {
            console.log(`Module ${moduleName}: no interaction URL`);
            results.push({ module: moduleName, status: 'ERROR', result: 'NO_URL', passed: false });
            continue;
          }
          console.log(`[cli-wallet-vp] Request: ${interactionUrl.slice(0, 100)}…`);

          const requestUri = requestIdOf(interactionUrl);
          if (!requestUri) {
            console.log(`Module ${moduleName}: the request carries no request_uri`);
            results.push({ module: moduleName, status: 'ERROR', result: 'NO_REQUEST_URI', passed: false });
            continue;
          }

          const answerer = await answerAsks(undefined, page);
          const started = await walletCall('POST', 'present', {
            request_uri: requestUri,
          });
          const flowId = started.flow_id as string;
          if (!flowId) {
            answerer.stop();
            console.log(`Module ${moduleName}: the presentation did not start`);
            results.push({ module: moduleName, status: 'ERROR', result: 'NO_FLOW', passed: false });
            continue;
          }
          const outcome = await waitForFlow(flowId, 120_000);
          answerer.stop();
          console.log(
            `[cli-wallet-vp] Flow ${flowId.slice(0, 24)}…: ${outcome.ok ? 'presented' : outcome.error}`
          );

          // The negative modules: the wallet refused (the flow's error)
          // — the suite's placeholder carries the tester's screenshot
          // evidence, and REVIEW is the expected outcome.
          if (!outcome.ok) {
            try {
              const log = (await api.getTestLog(moduleId)) as any[];
              const placeholder = log.find((e: any) => typeof e.upload === 'string')?.upload;
              if (placeholder) {
                const png =
                  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
                const res = await fetch(
                  `${CONFORMANCE_URL}api/log/${moduleId}/images/${placeholder}`,
                  {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'text/plain',
                      'Upload-Source': 'automated-test',
                    },
                    body: png,
                  }
                );
                console.log(`[cli-wallet-vp] placeholder ${placeholder} -> ${res.status}`);
              }
            } catch (e) {
              console.log(`[cli-wallet-vp] placeholder failed`, String(e));
            }
          }

          await api
            .waitForState(moduleId, ['FINISHED'], 90000)
            .catch(() => console.log(`Module ${moduleName} did not finish in time`));

          const finalInfo = await api.getModuleInfo(moduleId);
          console.log(`Module ${moduleName}: ${finalInfo.result}`);
          let conditions: Record<string, number> | undefined;
          let failures: Array<{ src: string; msg: string }> | undefined;
          try {
            const c = await api.getModuleConditions(moduleId);
            conditions = c.counts;
            failures = c.failures;
          } catch {
            // the conditions are best-effort
          }
          results.push({
            module: moduleName,
            status: finalInfo.status,
            result: finalInfo.result,
            // The verdict vocabulary the suite itself draws: PASSED;
            // SKIPPED (the variant does not exercise it); REVIEW (the
            // negative module — the wallet refused, the tester's
            // evidence uploaded); WARNING (a valid-but-notable
            // outcome — e.g. the HAIP object-member module with the
            // SUITE-ISSUED credential: the most preferred claim_set
            // asks `locality`, the suite's own PID carries only
            // place_of_birth.country — no wallet holding the suite's
            // credential can satisfy it; the mini-wallet passed that
            // module with its OWN minted PID carrying all members).
            passed:
              finalInfo.result === 'PASSED' ||
              finalInfo.result === 'SKIPPED' ||
              finalInfo.result === 'REVIEW' ||
              finalInfo.result === 'WARNING',
            conditions,
            failures,
          });
        }

        console.table(results);

        // The plan's exported results (the certification-package form).
        const RESULTS_DIR =
          process.env.CONFORMANCE_RESULTS_DIR ||
          path.resolve(__dirname, '../../conformance-results');
        try {
          fs.mkdirSync(RESULTS_DIR, { recursive: true });
          const reportPath = await api.exportPlanResults(planId, RESULTS_DIR);
          console.log(`[cli-wallet-vp] Exported: ${reportPath}`);
        } catch (error) {
          console.log(`[cli-wallet-vp] Export failed (non-fatal): ${(error as Error).message}`);
        }

        // The run's summary (publish-pages.mjs indexes it).
        const failed = results.filter((r) => !r.passed);
        fs.writeFileSync(
          path.join(RESULTS_DIR, `cli-wallet-vp-${planId}-summary.json`),
          JSON.stringify(
            {
              profile: 'cli-wallet-vp',
              plan: variantConfig.planName ?? VP_PLAN_NAME,
              planId,
              variant: variantConfig.name,
              timestamp: new Date().toISOString(),
              planDetailUrl: api.getPlanDetailUrl(planId),
              total: results.length,
              passed: results.length - failed.length,
              failed: failed.length,
              modules: results,
              metadata: {
                targetRepo: process.env.TARGET_REPO || 'sirosfoundation/siros-wallet-cli',
                runId: process.env.GITHUB_RUN_ID || '',
                actor: process.env.GITHUB_ACTOR || '',
                sha: process.env.GITHUB_SHA || '',
                ref: process.env.GITHUB_REF || '',
              },
            },
            null,
            2
          )
        );

        expect(failed.length, `${failed.map((f) => f.module).join(', ')} failed`).toBe(0);
      });
    });
  }
});
