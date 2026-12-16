import { NextResponse } from "next/server";

// Strips quotes/whitespace that are easy to paste into a hosting dashboard.
const clean = (value?: string) => value?.trim().replace(/^["']|["']$/g, "").trim();

const SHORT_LINK_HOSTS = new Set(["forms.gle", "goo.gl"]);

class FormLinkError extends Error {}

const parseUrl = (link: string) => new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);

/**
 * Turns a docs.google.com form link — the /viewform link (with or without a
 * pre-filled query), the edit link, the bare /forms/d/e/<id> link, or one that
 * already ends in /formResponse — into the matching /formResponse endpoint.
 */
function toFormResponseUrl(url: URL): string {
  if (url.hostname !== "docs.google.com") {
    throw new FormLinkError(`unsupported host ${url.hostname}`);
  }
  const match = url.pathname.match(/^(?:\/u\/\d+)?\/forms\/(?:u\/\d+\/)?d\/(e\/)?([\w-]+)/);
  if (!match) throw new FormLinkError("path is not a Google Form");
  return `https://docs.google.com/forms/d/${match[1] ?? ""}${match[2]}/formResponse`;
}

/**
 * Short links (forms.gle/...) only redirect and answer POSTs with 405, so
 * follow the redirect once and cache where it lands.
 */
async function resolveShortLink(url: URL): Promise<URL> {
  const res = await fetch(url, { method: "GET", redirect: "follow", cache: "no-store" });
  if (!res.url || res.url === url.toString()) {
    throw new FormLinkError(`short link did not redirect (HTTP ${res.status})`);
  }
  return new URL(res.url);
}

let cached: { link: string; endpoint: Promise<string> } | undefined;

function getEndpoint(link: string): Promise<string> {
  if (cached?.link === link) return cached.endpoint;
  const endpoint = (async () => {
    let url = parseUrl(link);
    if (SHORT_LINK_HOSTS.has(url.hostname)) url = await resolveShortLink(url);
    return toFormResponseUrl(url);
  })();
  cached = { link, endpoint };
  // Don't cache failures: a transient network error should be retried next time.
  endpoint.catch(() => {
    if (cached?.endpoint === endpoint) cached = undefined;
  });
  return endpoint;
}

// "entry.123", "123" and "entry_123" all become "entry.123".
const toEntryId = (id?: string) => {
  const value = clean(id);
  if (!value) return undefined;
  return `entry.${value.replace(/^entry[._]?/i, "")}`;
};

export async function POST(req: Request) {
  const formLink = clean(process.env.GOOGLE_FORM_LINK);
  const fieldIdName = toEntryId(process.env.GOOGLE_FORM_FIELD_ID_NAME);
  const fieldIdEmail = toEntryId(process.env.GOOGLE_FORM_FIELD_ID_EMAIL);
  const fieldIdMessage = toEntryId(process.env.GOOGLE_FORM_FIELD_ID_MESSAGE);

  if (!formLink || !fieldIdName || !fieldIdEmail || !fieldIdMessage) {
    console.error("[contact] Missing GOOGLE_FORM_* environment variables");
    return new NextResponse("Please configure the env variables", { status: 500 });
  }

  let endpoint: string;
  try {
    endpoint = await getEndpoint(formLink);
  } catch (error) {
    const reason = error instanceof FormLinkError ? error.message : "not a valid URL or could not be resolved";
    console.error(`[contact] GOOGLE_FORM_LINK could not be turned into a submit URL: ${reason}`);
    return new NextResponse("Contact form is misconfigured. Please try again later.", { status: 500 });
  }

  try {
    const { name, email, message } = await req.json();

    const body = new URLSearchParams({
      [fieldIdName]: name ?? "",
      [fieldIdEmail]: email ?? "",
      [fieldIdMessage]: message ?? "",
    });

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      console.error(`[contact] Google Form rejected the submission: HTTP ${res.status}`);
      return new NextResponse("Failed to submit form", { status: 502 });
    }

    return NextResponse.json("Success!");
  } catch (error) {
    console.error("[contact] Submission failed:", error);
    return new NextResponse("Internal error", { status: 500 });
  }
}
