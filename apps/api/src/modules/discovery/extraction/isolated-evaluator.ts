import type { Page } from "playwright";

/**
 * Evaluate a script in a dedicated isolated world of the page's main frame.
 *
 * An isolated world shares the DOM with the page but has its own JavaScript
 * globals, so page scripts cannot tamper with the built-ins our extraction
 * relies on (Array.prototype, JSON, Element.prototype methods, ...). This is
 * the same mechanism browser extensions use for content scripts.
 */
export class InPageScriptError extends Error {
  constructor(message: string, public readonly contextLost: boolean) {
    super(message);
    this.name = "InPageScriptError";
  }
}

export async function evaluateInIsolatedWorld(
  page: Page,
  script: string,
  argument: unknown,
  timeoutMs: number
): Promise<unknown> {
  const session = await page.context().newCDPSession(page);
  let timer: NodeJS.Timeout | undefined;
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: "metamate-discovery",
      grantUniveralAccess: false
    });
    const evaluation = session.send("Runtime.evaluate", {
      expression: `(${script})(${JSON.stringify(argument)})`,
      contextId: executionContextId,
      returnByValue: true,
      awaitPromise: true,
      silent: true,
      timeout: timeoutMs
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new InPageScriptError("In-page script timed out", false)), timeoutMs + 1000);
    });
    const response = await Promise.race([evaluation, timeout]);
    if (response.exceptionDetails) {
      const description = response.exceptionDetails.exception?.description ?? response.exceptionDetails.text;
      throw new InPageScriptError(`In-page script failed: ${description.split("\n")[0]}`, false);
    }
    return response.result.value;
  } catch (error) {
    if (error instanceof InPageScriptError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const contextLost = /context|destroyed|navigat|Cannot find|detached/i.test(message);
    throw new InPageScriptError(`In-page evaluation failed: ${message.split("\n")[0]}`, contextLost);
  } finally {
    if (timer) clearTimeout(timer);
    await session.detach().catch(() => undefined);
  }
}
