/**
 * CLI Wallet Conformance Tests — siros-walletd (the SIROS CLI wallet)
 *
 * Runs the OpenID Foundation Conformance Suite OID4VCI wallet test plan
 * against the CLI wallet's service (siros-walletd, the engine
 * in-process) instead of wallet-frontend + go-wallet-backend: the
 * same suites judge the wallet by its HTTP traffic, driven through
 * the same control API the `siros-wallet` binary drives.
 *
 * The driver difference (the family's fourth harness):
 *   - the mini-wallet: Playwright navigates `?offer=<url>` (a wasm page)
 *   - the Android wallet: ADB drives intents
 *   - THIS WALLET: the spec POSTs the offer to the service's /issue,
 *     answers the asks through the real SSE + answer routes, polls
 *     the flow's result, and the suite judges the wallet's traffic.
 *
 * Prerequisites:
 *   - `make up-cli-wallet` (the stack; wallet-frontend and
 *     wallet-backend disabled)
 *   - The wallet on the host (from the siros-wallet-cli checkout):
 *     `./target/debug/siros-walletd --config conformance/walletd.toml &`
 *   - /etc/hosts entry: 127.0.0.1 localhost.emobix.co.uk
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
const VCI_PLAN_NAME = 'oid4vci-1_0-wallet-test-plan';
const VCI_CONFIG_PATH = path.resolve(
  __dirname,
  '../../configs/conformance/vci-wallet-config.json'
);

// The variants: the same set the mini-wallet spec runs (the agreed
// plan — the pre-authorized grant both modes, the authorization-code
// grant both modes).
const VARIANTS = [
  {
    name: 'sd_jwt_vc / pre-authorized_code / immediate',
    variant: {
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
    },
  },
  {
    name: 'sd_jwt_vc / pre-authorized_code / deferred',
    variant: {
      credential_format: 'sd_jwt_vc',
      vci_grant_type: 'pre_authorization_code',
      vci_credential_issuance_mode: 'deferred',
      vci_credential_offer_variant: 'by_value',
      sender_constrain: 'dpop',
      vci_credential_encryption: 'plain',
      fapi_profile: 'vci',
      fapi_request_method: 'unsigned',
      client_auth_type: 'private_key_jwt',
      authorization_request_type: 'simple',
      vci_authorization_code_flow_variant: 'issuer_initiated',
    },
  },
  {
    name: 'sd_jwt_vc / authorization_code / immediate',
    variant: {
      credential_format: 'sd_jwt_vc',
      vci_grant_type: 'authorization_code',
      vci_credential_issuance_mode: 'immediate',
      vci_credential_offer_variant: 'by_value',
      sender_constrain: 'dpop',
      vci_credential_encryption: 'plain',
      fapi_profile: 'vci',
      fapi_request_method: 'unsigned',
      client_auth_type: 'private_key_jwt',
      authorization_request_type: 'simple',
      vci_authorization_code_flow_variant: 'issuer_initiated',
    },
  },
  {
    name: 'sd_jwt_vc / authorization_code / deferred',
    variant: {
      credential_format: 'sd_jwt_vc',
      vci_grant_type: 'authorization_code',
      vci_credential_issuance_mode: 'deferred',
      vci_credential_offer_variant: 'by_value',
      sender_constrain: 'dpop',
      vci_credential_encryption: 'plain',
      fapi_profile: 'vci',
      fapi_request_method: 'unsigned',
      client_auth_type: 'private_key_jwt',
      authorization_request_type: 'simple',
      vci_authorization_code_flow_variant: 'issuer_initiated',
    },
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
 * The ask answerer: subscribes the SSE, answers every ask (the
 * consent allows — the certification suite's wallet auto-consents by
 * the plan's own design, the mini host does the same for the
 * mini-wallet; the tx_code echoes the suite's expected code). The
 * authorization notice is the browser leg, headless: the harness
 * fetches the URL and the AS's redirect lands on the wallet's own
 * /cb, which resumes the flow — no answer, the notice is not a gate.
 */
async function answerAsks(
  expectTxCode?: string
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
              if (url) {
                console.log(`[cli-wallet] the authorization leg: fetching ${url.slice(0, 90)}…`);
                // The browser, headless: the fetch follows the AS's
                // redirect onto the wallet's own /cb (the service
                // resumes the flow there).
                await fetch(url).catch((e) =>
                  console.log(`[cli-wallet] the authorization fetch failed: ${e}`)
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

/** Start the offer flow and wait for the flow id. The client identity
 * members ride beside the offer (the engine's flow-params contract:
 * client_id, client_key_kid, redirect_uri) — the private_key_jwt
 * signs with the wallet's own device key, the one the plan's config
 * registered; the redirect_uri is the AS's code target (the wallet's
 * own /cb, the headless browser's landing). */
async function startOffer(
  offerUrl: string,
  clientId?: string,
  clientKeyKid?: string,
  redirectUri?: string
): Promise<string> {
  const started = await walletCall('POST', 'issue', {
    offer: offerUrl,
    client_id: clientId ?? '',
    client_key_kid: clientKeyKid ?? '',
    redirect_uri: redirectUri ?? '',
  });
  const flowId = (started.flow_id as string) ?? '';
  if (!flowId) {
    throw new Error(`the flow did not start: ${JSON.stringify(started)}`);
  }
  return flowId;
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

// =============================================================================
// Tests
// =============================================================================

test.describe('CLI wallet (siros-walletd) — OID4VCI', () => {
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
      test('should pass all VCI conformance modules against the CLI wallet', async () => {
        test.setTimeout(600_000);

        const config = JSON.parse(fs.readFileSync(VCI_CONFIG_PATH, 'utf-8'));
        if (process.env.GITHUB_ACTOR) config.developer = process.env.GITHUB_ACTOR;
        if (process.env.GITHUB_SHA) {
          config.description = `${config.description || ''} [cli-wallet ${process.env.GITHUB_SHA.slice(0, 7)}]`.trim();
        }
        // The CLI wallet has no redirect page — the AS sends the code to
        // the service's own redirect listener (the flow-action route is
        // the manual path). The redirect_uri: the wallet's own port.
        config.client = config.client || {};
        config.client.redirect_uri = `${WALLET_URL}cb`;
        // The wallet's CLIENT key: the suite registers the WALLET's own
        // device key (the OIDF plan's client.jwks) — the private half
        // never leaves the wallet's WSCD; the plan config carries only
        // the public JWK. The fixture key the config ships is the
        // browser harness's; this wallet signs with its own.
        const device = await walletCall('GET', 'device');
        const clientKeyKid = device.kid as string;
        config.client.jwks = { keys: [device.jwk] };
        const clientId = config.client.client_id as string;
        const redirectUri = config.client.redirect_uri as string;
        const configJson = JSON.stringify(config);

        const plan = await api.createTestPlan(VCI_PLAN_NAME, configJson, variantConfig.variant);
        const planId = plan.id;
        const planModules = plan.modules.map((m) => m.testModule);
        console.log(`[cli-wallet] Created plan ${planId} with ${planModules.length} modules`);

        const results: Array<{
          module: string;
          status: string;
          result: string;
          passed: boolean;
          conditions?: Record<string, number>;
          failures?: Array<{ src: string; msg: string }>;
        }> = [];

        const conditionsOf = async (moduleId: string) => {
          try {
            const { counts, failures } = await api.getModuleConditions(moduleId);
            return { conditions: counts, failures };
          } catch {
            return {};
          }
        };

        for (const moduleName of planModules) {
          if (BLACKLIST[moduleName]) {
            console.log(`\n[cli-wallet] SKIP ${moduleName}: ${BLACKLIST[moduleName]}`);
            results.push({
              module: moduleName,
              status: 'SKIPPED',
              result: `blacklisted: ${BLACKLIST[moduleName]}`,
              passed: true,
            });
            continue;
          }
          console.log(`\n[cli-wallet] === Module: ${moduleName} ===`);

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
              passed: info.result === 'PASSED',
              ...(await conditionsOf(moduleId)),
            });
            continue;
          }

          // WAITING: the suite published the offer; the CLI wallet
          // takes it through the control API.
          const interactionUrl = await api.getWalletInteractionUrl(moduleId);
          if (!interactionUrl) {
            console.log(`Module ${moduleName}: no interaction URL`);
            results.push({ module: moduleName, status: 'ERROR', result: 'NO_URL', passed: false });
            continue;
          }
          console.log(`[cli-wallet] Offer: ${interactionUrl.slice(0, 100)}…`);

          // The ask answerer rides the flow (the consents, the tx
          // codes). The suite's pre-authorized grants carry no code;
          // the answerer's default answers every consent. The tx
          // code: the suite's own expected value (123456 — the same
          // constant the mini-wallet's page config answers with,
          // proven live in the passing runs).
          const answerer = await answerAsks('123456');
          const flowId = await startOffer(interactionUrl, clientId, clientKeyKid, redirectUri);
          const outcome = await waitForFlow(flowId, 120_000);
          answerer.stop();
          console.log(`[cli-wallet] Flow ${flowId}: ${outcome.ok ? 'ok' : outcome.error}`);

          const finalInfo = await api.waitForState(moduleId, ['FINISHED'], 180000).then(
            async () => api.getModuleInfo(moduleId),
            () => api.getModuleInfo(moduleId)
          );
          console.log(`Module ${moduleName}: ${finalInfo.result}`);
          results.push({
            module: moduleName,
            status: finalInfo.status,
            result: finalInfo.result,
            passed: finalInfo.result === 'PASSED' || finalInfo.result === 'SKIPPED',
            ...(await conditionsOf(moduleId)),
          });
        }

        console.table(results);

        // The plan's exported results (the certification-package form).
        const RESULTS_DIR = process.env.CONFORMANCE_RESULTS_DIR || path.resolve(__dirname, '../../conformance-results');
        try {
          fs.mkdirSync(RESULTS_DIR, { recursive: true });
          const reportPath = await api.exportPlanResults(planId, RESULTS_DIR);
          console.log(`[cli-wallet] Exported: ${reportPath}`);
        } catch (error) {
          console.log(`[cli-wallet] Export failed (non-fatal): ${(error as Error).message}`);
        }

        // The run's summary (publish-pages.mjs indexes it).
        const failed = results.filter((r) => !r.passed);
        fs.writeFileSync(
          path.join(RESULTS_DIR, `cli-wallet-vci-${planId}-summary.json`),
          JSON.stringify(
            {
              profile: 'cli-wallet',
              plan: VCI_PLAN_NAME,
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
