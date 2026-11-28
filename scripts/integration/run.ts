// npm run test:integration
//
// An end-to-end check of the product rules against a real Postgres: both
// sample imports, staff edits, sends, replies (including a repeated webhook),
// commitments, and automations under a controlled clock with a flaky provider.
//
// It WIPES the database it runs against, so it refuses to run unless you give
// it a separate one:
//
//   createdb levyline_test
//   TEST_DATABASE_URL=postgres://localhost:5432/levyline_test npm run test:integration

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.error("Set TEST_DATABASE_URL to a throwaway database (it will be wiped). See the comment at the top of this file.");
  process.exit(2);
}
process.env.DATABASE_URL = url;
delete process.env.RESEND_API_KEY; // always the local mailbox
process.env.EMAIL_RECEIVING_DOMAIN = "replies.levyline.local";
process.env.RESEND_WEBHOOK_SECRET = "whsec_bG9jYWwtc2ltdWxhdG9yLXNlY3JldC0xMjM0NTY=";
process.env.LEVYLINE_WORKER = "off";

// Imported after the environment is set: the pool reads DATABASE_URL on load.
void import("./scenario");
