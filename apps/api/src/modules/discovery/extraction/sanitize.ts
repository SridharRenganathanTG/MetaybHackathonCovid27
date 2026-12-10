/**
 * Sanitisation of untrusted page text and URLs before they leave the API.
 *
 * Field values, cookies and hidden inputs are never collected in the first
 * place; this layer is a second line of defence for secrets that a page
 * renders as visible text or embeds in link URLs.
 */

export const REDACTED = "[REDACTED]";

const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, // Stripe-style keys
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g, // OpenAI / Anthropic-style keys
  /\bgsk_[A-Za-z0-9]{20,}/g, // Groq keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API keys
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g
];

/** Long unbroken mixed letter/digit runs: likely tokens, hashes or keys. */
const GENERIC_TOKEN = /\b(?=[A-Za-z0-9_\-+/]*\d)(?=[A-Za-z0-9_\-+/]*[A-Za-z])[A-Za-z0-9_\-+/]{40,}={0,2}/g;

const SENSITIVE_QUERY_PARAMETER =
  /^(?:access[_-]?token|id[_-]?token|refresh[_-]?token|token|auth|authorization|api[_-]?key|apikey|key|secret|client[_-]?secret|password|passwd|pwd|pass|session|session[_-]?id|sessionid|sid|jsessionid|phpsessid|code|state|nonce|signature|sig|x-amz-signature|x-amz-credential|x-amz-security-token|jwt|otp|reset[_-]?token|ticket|saml(?:request|response)?)$/i;

// Control characters, zero-width and bidirectional override characters.
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g;

export class Sanitizer {
  private redactionCount = 0;

  get redactions(): number {
    return this.redactionCount;
  }

  text(value: string | null | undefined, maxLength = 200): string {
    if (!value) return "";
    let result = value.replace(UNSAFE_CHARACTERS, " ").replace(/\s+/g, " ").trim();
    for (const pattern of [...SECRET_TEXT_PATTERNS, GENERIC_TOKEN]) {
      result = result.replace(pattern, () => {
        this.redactionCount += 1;
        return REDACTED;
      });
    }
    if (result.length > maxLength) result = `${result.slice(0, maxLength - 1)}…`;
    return result;
  }

  /** True when the value embeds a URL query parameter whose name suggests a secret. */
  hasSensitiveUrlParameter(value: string): boolean {
    for (const match of value.matchAll(/[?&;]([^=&#"'\s]+)=/g)) {
      if (SENSITIVE_QUERY_PARAMETER.test(match[1]!)) {
        this.redactionCount += 1;
        return true;
      }
    }
    return false;
  }

  nullableText(value: string | null | undefined, maxLength = 200): string | null {
    const result = this.text(value, maxLength);
    return result ? result : null;
  }

  /**
   * Remove credentials, redact sensitive query parameter values and
   * well-known secret formats from a URL. Returns null for unparsable input.
   */
  url(value: string | null | undefined): string | null {
    if (!value) return null;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (url.username || url.password) {
      url.username = "";
      url.password = "";
      this.redactionCount += 1;
    }
    for (const name of [...new Set(url.searchParams.keys())]) {
      if (SENSITIVE_QUERY_PARAMETER.test(name)) {
        url.searchParams.set(name, "REDACTED");
        this.redactionCount += 1;
      }
    }
    let href = url.href;
    for (const pattern of SECRET_TEXT_PATTERNS) {
      href = href.replace(pattern, () => {
        this.redactionCount += 1;
        return "REDACTED";
      });
    }
    return href.length > 2048 ? null : href;
  }
}
