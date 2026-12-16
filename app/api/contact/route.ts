import { NextResponse } from "next/server";

// Strips quotes/whitespace that are easy to paste into a hosting dashboard.
const clean = (value?: string) => value?.trim().replace(/^["']|["']$/g, "").trim();

/**
 * Accepts any form link Google gives you — the edit link, the /viewform link
 * (with or without a pre-filled query), or the bare /forms/d/e/<id> link —
 * and returns the matching /formResponse endpoint.
 */
function toFormResponseUrl(link: string): string {
  const withProtocol = /^https?:\/\//i.test(link) ? link : `https://${link}`;
  const url = new URL(withProtocol);
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/(viewform|formResponse|edit)\/?$/i, "").replace(/\/$/, "");
  return `${url.origin}${url.pathname}/formResponse`;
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
    endpoint = toFormResponseUrl(formLink);
  } catch {
    console.error("[contact] GOOGLE_FORM_LINK is not a valid URL");
    return new NextResponse("Invalid GOOGLE_FORM_LINK", { status: 500 });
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
      console.error(`[contact] Google Form rejected the submission: HTTP ${res.status} from ${endpoint}`);
      return new NextResponse("Failed to submit form", { status: 502 });
    }

    return NextResponse.json("Success!");
  } catch (error) {
    console.error("[contact] Submission failed:", error);
    return new NextResponse("Internal error", { status: 500 });
  }
}
