import { config } from "dotenv";
import {
  listResendReceivedEmails,
  matchesConfiguredReceivingAddress,
  signSvixWebhookForTest,
} from "../src/lib/resend-inbound";

config({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  const targetAddress = process.env.RESEND_RECEIVING_ADDRESS?.trim();
  const endpointUrl =
    process.env.LOCAL_WEBHOOK_URL?.trim() ||
    "http://localhost:3000/api/webhooks/resend-inbound";

  if (!apiKey || !secret) {
    console.error("Missing RESEND_API_KEY or RESEND_WEBHOOK_SECRET in .env.local.");
    process.exit(1);
  }

  let emailId = process.argv[2]?.trim();
  let emailTo: string[] = targetAddress ? [targetAddress] : [];

  if (!emailId) {
    const items = await listResendReceivedEmails(apiKey, 25);
    const matching = items.find((item) =>
      matchesConfiguredReceivingAddress(item.to, targetAddress)
    );
    if (!matching) {
      console.error(
        `No received email found in Resend matching ${
          targetAddress ?? "(any address)"
        }. Pass an explicit email_id as an argument or forward a test email first.`
      );
      process.exit(1);
    }
    emailId = matching.id;
    emailTo = matching.to ?? emailTo;
    console.log(`Using latest matching email: ${emailId} (${matching.subject ?? ""})`);
  }

  const rawBody = JSON.stringify({
    type: "email.received",
    created_at: new Date().toISOString(),
    data: {
      email_id: emailId,
      to: emailTo,
    },
  });

  const headers = signSvixWebhookForTest(rawBody, secret);
  const res = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: rawBody,
  });

  const text = await res.text();
  console.log(`POST ${endpointUrl} -> HTTP ${res.status}`);
  console.log(text);
}

main().catch((err) => {
  console.error("Test webhook failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
