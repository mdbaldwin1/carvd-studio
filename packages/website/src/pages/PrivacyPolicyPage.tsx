import SEO from "../components/SEO";
import Header from "../components/Header";
import Footer from "../components/Footer";

const highlightBoxStyle = {
  background: "rgba(174,164,191,0.12)",
  borderColor: "rgba(174,164,191,0.4)",
};

export default function PrivacyPolicyPage() {
  return (
    <div className="site-shell">
      <SEO
        title="Privacy Policy"
        description="Carvd Studio privacy policy. Learn how we handle your data — spoiler: your designs stay on your computer."
        path="/privacy"
      />
      <Header />

      {/* Main Content */}
      <main id="main-content" className="container flex-1">
        <div className="py-16 max-md:py-12 max-sm:py-8">
          <div className="mx-auto max-w-3xl">
            <h1 className="mb-6 text-5xl font-bold max-md:text-3xl max-sm:text-2xl">
              Privacy Policy
            </h1>
            <p className="mb-16 text-text-muted max-md:mb-12 max-sm:mb-8">
              Last updated: November 30, 2026
            </p>

            <div className="grid gap-12 max-md:gap-8">
              {/* Introduction */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Our Commitment to Your Privacy
                </h2>
                <p className="mb-4 text-text-muted">
                  Project files and designs remain local unless you explicitly
                  export or share them. Carvd Studio offers optional anonymous
                  product analytics.
                </p>
                <div
                  className="rounded-lg border p-8 max-sm:p-6"
                  style={highlightBoxStyle}
                >
                  <p className="font-semibold">
                    Analytics never includes project names, filenames, paths,
                    notes, dimensions, design content, email addresses, or
                    license keys.
                  </p>
                </div>
              </section>

              {/* Data Collection */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Data We Don't Collect
                </h2>
                <p className="mb-4 text-text-muted">
                  Carvd Studio is an offline-first desktop application. We do
                  not collect:
                </p>
                <ul className="grid gap-2 text-text-muted">
                  <li>- Your furniture designs or project files</li>
                  <li>
                    - Project names, filenames, paths, notes, dimensions, and
                    design content
                  </li>
                  <li>- Cross-site profiling or advertising identifiers</li>
                  <li>- Device fingerprints or hardware information</li>
                  <li>- Location data</li>
                </ul>
              </section>

              {/* Local Storage */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Data Stored on Your Computer
                </h2>
                <p className="mb-4 text-text-muted">
                  Project files and design data are stored locally on your
                  computer:
                </p>
                <ul className="grid gap-2 text-text-muted">
                  <li>
                    <strong>Project files (.carvd):</strong> Saved wherever you
                    choose on your filesystem. These files contain your designs
                    and are never transmitted to us.
                  </li>
                  <li>
                    <strong>Application preferences:</strong> Your settings
                    (units, grid size, theme, etc.) are stored locally in your
                    operating system's standard application data folder.
                  </li>
                  <li>
                    <strong>License information:</strong> Your license key and
                    activation status are stored locally to enable offline use.
                  </li>
                  <li>
                    <strong>Auto-recovery data:</strong> Temporary backups of
                    your work are stored locally to protect against crashes.
                  </li>
                </ul>
              </section>

              {/* License Verification */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  License Verification
                </h2>
                <p className="mb-4 text-text-muted">
                  Core desktop editing works offline. Internet can be used for
                  optional analytics, license verification, and updates:
                </p>
                <ul className="grid gap-2 text-text-muted">
                  <li>
                    When you activate a license, Carvd verifies the key and
                    registers the installation with its licensing service. A
                    signed certificate lets the desktop app verify perpetual
                    access offline.
                  </li>
                </ul>
                <p className="mt-4 text-text-muted">
                  Desktop anonymous analytics is explicit opt-in and manageable
                  in App Settings → Data & License. Website pageviews,
                  downloads, and checkout starts operate only when that
                  deployment is configured. Desktop events include a coarse
                  operating-system category and app version. Verified purchase
                  conversion sends only product, currency, value cents, and test
                  mode.
                </p>
              </section>

              {/* Purchase Information */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Purchase Information
                </h2>
                <p className="mb-4 text-text-muted">
                  Stripe or Lemon Squeezy hosts checkout and collects the
                  billing, contact and payment details needed to process your
                  order. You can identify the provider on the checkout page.
                  Your card details go directly to that provider.
                </p>
                <p className="mb-4 text-text-muted">
                  Carvd receives your email address, order identifiers and
                  payment status to issue your license, handle refunds and
                  provide support. We keep encrypted recovery copies of your
                  email address and license key. For Stripe purchases, our email
                  delivery service receives your address and key to send your
                  license or a replacement copy you request.
                </p>
                <p className="text-text-muted">
                  For Stripe checkout, this browser tab stores a random purchase
                  identifier so that a retry can resume your checkout and show
                  the payment status. When present, a first-party referral
                  cookie lets Carvd associate your purchase with a referral.
                </p>
              </section>

              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Accounts, referrals and support
                </h2>
                <p className="mb-4 text-text-muted">
                  When you open an account, Carvd stores your name, account
                  email, password verification data, session and authentication
                  records. Sign-in and abuse protection can process network
                  addresses and browser information. Better Auth runs on Carvd’s
                  API. A first-party session cookie keeps you signed in. Our
                  mail provider receives your address for verification, recovery
                  or license delivery. Authorized support staff can recover a
                  customer email or license key. Carvd records those actions and
                  changes to licenses, device access and affiliate accounts.
                </p>
                <p className="mb-4 text-text-muted">
                  An eligible referral can set an opaque first-party cookie for
                  the agreement’s attribution window, normally 30 days. Carvd
                  records daily click totals, purchase attribution and agreement
                  acceptance. We compare account and order information to review
                  self-referrals. Affiliates see redacted sales, commission
                  adjustments and payout history. Carvd records the currency,
                  amount, date, method and reference of external payouts. Bank
                  details and tax forms stay outside the portal.
                </p>
                <p className="text-text-muted">
                  The sign-in, administration, affiliate and checkout return
                  pages exclude public website analytics. Referral capture also
                  uses a page without public analytics. Support searches, key
                  reveals, payment identifiers and affiliate ledger activity
                  stay out of PostHog. Public analytics report the page path and
                  omit URL query strings, fragments and referral addresses.
                  Carvd uses its own database for operational reporting.
                </p>
              </section>

              {/* Third Parties */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Third-Party Services
                </h2>
                <p className="mb-4 text-text-muted">
                  Carvd Studio uses the following third-party services:
                </p>
                <ul className="grid gap-2 text-text-muted">
                  <li>
                    Stripe hosts Stripe Checkout and processes the payment.
                    <a
                      href="https://stripe.com/privacy"
                      className="ml-2 text-accent"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Stripe privacy policy
                    </a>
                  </li>
                  <li>
                    Lemon Squeezy processes purchases made through its checkout
                    and holds their original order and license records.
                    <a
                      href="https://www.lemonsqueezy.com/privacy"
                      className="ml-2 text-accent"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Lemon Squeezy privacy policy
                    </a>
                  </li>
                  <li>
                    <strong>PostHog:</strong> Optional anonymous product
                    analytics and verified conversion measurement.
                  </li>
                </ul>
                <p className="mt-4 text-text-muted">
                  You can change the desktop analytics choice at any time in App
                  Settings → Data & License. When disabled, queued analytics and
                  the anonymous installation identifier are deleted.
                </p>
              </section>

              {/* Your Rights */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">Your Rights</h2>
                <p className="mb-4 text-text-muted">
                  You can manage optional analytics and have the right to:
                </p>
                <ul className="grid gap-2 text-text-muted">
                  <li>
                    - Request information about any data we hold about you
                    (including account, purchase or affiliate records)
                  </li>
                  <li>- Request deletion of your purchase records</li>
                  <li>- Deactivate your license from your devices</li>
                  <li>
                    - Contact us with any privacy-related questions or concerns
                  </li>
                </ul>
              </section>

              {/* Contact */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">Contact Us</h2>
                <p className="text-text-muted">
                  If you have any questions about this privacy policy or our
                  privacy practices, please contact us at{" "}
                  <a
                    href="mailto:support@carvd-studio.com"
                    className="text-accent"
                  >
                    support@carvd-studio.com
                  </a>
                </p>
              </section>

              {/* Changes */}
              <section>
                <h2 className="mb-4 text-2xl font-bold">
                  Changes to This Policy
                </h2>
                <p className="text-text-muted">
                  We may update this privacy policy from time to time. We will
                  notify you of any significant changes by posting the new
                  policy on this page and updating the "Last updated" date. We
                  encourage you to review this policy periodically.
                </p>
              </section>
            </div>

            {/* Back Link */}
            <a
              href="/"
              className="mt-16 inline-flex items-center gap-1 font-medium text-accent transition-colors hover:text-accent-hover hover:underline max-md:mt-12 max-sm:mt-8"
            >
              ← Back to Home
            </a>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
