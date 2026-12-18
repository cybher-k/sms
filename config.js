// Fill these in from Supabase → Project Settings → API.
// The publishable (or legacy anon) key is safe to put here. NEVER put the service-role key or the Paystack secret key in this site.
window.SMS_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT-REF.supabase.co",
  supabaseKey: "sb_publishable_xxx",
  // "paystack" (default): MoMo through Paystack, loans paid out by Paystack.
  // "manual": members send MoMo to the number in Settings and you approve each payment.
  // Use the same value as paymentMode in the member app (lib/core/constants.dart).
  PAYMENT_MODE: "paystack",
};
