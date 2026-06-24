import { workflow, pause } from "libretto";
import { log } from "../shared/utils.js";

const SHADOW_HOST = "#chew-testresults";
const RESULT_CARD_CLS = "Bz9wRV2pp5iuJiubeLtX";

export default workflow("athena-test-results", { authProfile: "athena-privia" }, async (ctx) => {
  const { page, session } = ctx;

  log("Navigating to portal...");
  await page.goto("https://8042-1.portal.athenahealth.com/");
  await page.waitForLoadState("networkidle");

  const needsLogin = await page.locator('text=Log in with').isVisible({ timeout: 2000 }).catch(() => false);
  if (needsLogin) {
    log("Login required — sign in, then run: npx libretto resume --session " + session);
    await pause(session);
    await page.waitForLoadState("networkidle");
  }

  log("Navigating to Test Results via nav...");
  await page.locator('a:has-text("My Health")').first().click();
  await page.waitForLoadState("networkidle");
  await page.locator('a:has-text("Test Results")').first().click();
  await page.waitForLoadState("networkidle");

  // Wait for shadow DOM result cards to render
  await page.waitForFunction(
    (hostId) => {
      const host = document.querySelector(hostId);
      return !!(host as any)?.shadowRoot?.querySelector('[role="button"]');
    },
    SHADOW_HOST,
    { timeout: 10000 }
  );

  const cardCount: number = await page.evaluate(({ hostId, cls }) => {
    const host = document.querySelector(hostId) as HTMLElement;
    const shadow = (host as any).shadowRoot as ShadowRoot;
    return shadow.querySelectorAll(`[role="button"].${cls}`).length;
  }, { hostId: SHADOW_HOST, cls: RESULT_CARD_CLS });

  log(`Found ${cardCount} result cards. Extracting first 3...`);

  const results: { name: string; analyte: string; value: string; status: string; date: string }[] = [];

  for (let i = 0; i < Math.min(cardCount, 3); i++) {
    log(`Clicking result ${i + 1}...`);

    await page.evaluate(({ hostId, cls, index }) => {
      const host = document.querySelector(hostId) as HTMLElement;
      const shadow = (host as any).shadowRoot as ShadowRoot;
      const cards = Array.from(shadow.querySelectorAll(`[role="button"].${cls}`)) as HTMLElement[];
      cards[index]?.click();
    }, { hostId: SHADOW_HOST, cls: RESULT_CARD_CLS, index: i });

    // Wait for detail view (h1 appears in shadow DOM)
    await page.waitForFunction(
      (hostId) => {
        const host = document.querySelector(hostId) as HTMLElement;
        const shadow = (host as any).shadowRoot as ShadowRoot;
        return !!shadow.querySelector("h1");
      },
      SHADOW_HOST,
      { timeout: 8000 }
    ).catch(() => log("Warning: detail view timed out, proceeding"));

    await page.waitForTimeout(400);

    const detail = await page.evaluate(({ hostId }) => {
      const host = document.querySelector(hostId) as HTMLElement;
      const shadow = (host as any).shadowRoot as ShadowRoot;

      const name = shadow.querySelector("h1")?.textContent?.trim() ?? "";

      const allLeaves = Array.from(shadow.querySelectorAll("*")).filter((el) => {
        if (el.children.length !== 0) return false;
        if ((el.textContent?.trim().length ?? 0) === 0) return false;
        return el.tagName !== "STYLE" && el.tagName !== "SCRIPT";
      });

      // ARIA description text: "Result detail N. analyte. status. value unit. within normal range..."
      const ariaEl = allLeaves.find((el) => el.textContent?.trim().startsWith("Result detail"));
      const ariaText = ariaEl?.textContent?.trim() ?? "";
      const ariaMatch = ariaText.match(
        /Result detail \d+\.\s*(.+?)\.\s*(Normal|Abnormal|High|Low)\.\s*([\d.]+)\s+([^\s.]+)/i
      );

      const analyte = ariaMatch ? ariaMatch[1].trim() : "";
      const status   = ariaMatch ? ariaMatch[2].trim() : "";
      const value    = ariaMatch ? ariaMatch[3].trim() : "";
      const unit     = ariaMatch ? ariaMatch[4].trim() : "";

      // Ordered date from "Ordered by ... | MM/DD/YYYY"
      const orderedEl = allLeaves.find((el) => el.textContent?.includes("Ordered by"));
      const dateMatch = orderedEl?.textContent?.match(/\d{1,2}\/\d{1,2}\/\d{4}/);
      const date = dateMatch?.[0] ?? "";

      return { name, analyte, unit, value, status, date };
    }, { hostId: SHADOW_HOST });

    log(`  → ${detail.name} | ${detail.analyte} | ${detail.value} ${detail.unit} | ${detail.status} | ${detail.date}`);
    results.push(detail);

    // Click "Back to Test Results" — check shadow DOM (a + button) then main document
    await page.evaluate(({ hostId }) => {
      const host = document.querySelector(hostId) as HTMLElement;
      const shadow = (host as any).shadowRoot as ShadowRoot;
      const shadowEls = Array.from(shadow.querySelectorAll("a, button, [role='button']")) as HTMLElement[];
      const shadowBack = shadowEls.find((el) => el.textContent?.toLowerCase().includes("back"));
      if (shadowBack) { shadowBack.click(); return; }
      // Fallback: main document
      const mainEls = Array.from(document.querySelectorAll("a, button")) as HTMLElement[];
      const mainBack = mainEls.find((el) => el.textContent?.toLowerCase().includes("back to test"));
      mainBack?.click();
    }, { hostId: SHADOW_HOST });

    // Wait for h1 to disappear (detail view gone)
    await page.waitForFunction(
      (hostId) => {
        const host = document.querySelector(hostId) as HTMLElement;
        const shadow = (host as any).shadowRoot as ShadowRoot;
        return !shadow.querySelector("h1");
      },
      SHADOW_HOST,
      { timeout: 6000 }
    ).catch(() => {});

    // Wait for card list to reappear
    await page.waitForFunction(
      ({ hostId, cls }) => {
        const host = document.querySelector(hostId) as HTMLElement;
        const shadow = (host as any).shadowRoot as ShadowRoot;
        return shadow.querySelectorAll(`[role="button"].${cls}`).length > 0;
      },
      { hostId: SHADOW_HOST, cls: RESULT_CARD_CLS },
      { timeout: 8000 }
    ).catch(() => {});
  }

  log("\nFinal results:");
  results.forEach((r, i) =>
    log(`  ${i + 1}. ${r.name} | ${r.analyte} | ${r.value} ${r.unit} | ${r.status} | ${r.date}`)
  );

  return results;
});
