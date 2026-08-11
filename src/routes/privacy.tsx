import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/legal/LegalPage";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy policy | Rentroll" },
      {
        name: "description",
        content:
          "How Rentroll collects, uses and protects tenant, owner and applicant information across Nigerian and United States portfolios.",
      },
      { property: "og:title", content: "Privacy policy | Rentroll" },
      {
        property: "og:description",
        content:
          "What data Rentroll holds, why it holds it, how long it keeps it, and the choices people have.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      updated="4 August 2026"
      intro="This page is maintained by the Rentroll team to explain what information the product holds about people, why it holds it, and how it is handled. Your organisation decides what is entered, and remains responsible for how that information is used."
    >
      <LegalSection heading="1. Information we hold">
        <p>
          Account information for the people who sign in, such as name, email address, role and
          property scope. Records your organisation enters, such as property and unit details,
          tenancy terms, rent and fee schedules, payments, work orders, inspections and documents.
          Applicant information entered during screening, such as contact details, stated income and
          the outcome of checks your team records.
        </p>
      </LegalSection>

      <LegalSection heading="2. Why we hold it">
        <p>
          To run the workspace: to show a portfolio, calculate balances and arrears, track
          compliance deadlines, send the notifications you enable, and produce owner statements. We
          do not sell personal information, and we do not use tenant or applicant records for
          advertising.
        </p>
      </LegalSection>

      <LegalSection heading="3. Separation between organisations">
        <p>
          Records belong to a single organisation. Access is gated by organisation, by the
          permissions attached to a role, and by the properties a membership is scoped to. Data does
          not cross organisations.
        </p>
      </LegalSection>

      <LegalSection heading="4. Screening and adverse action">
        <p>
          Where your team records the result of a background, credit or reference check, that
          outcome sits with the application. Decisions taken on the basis of a report carry local
          obligations, including adverse action notices in the United States. Your organisation is
          responsible for issuing those notices.
        </p>
      </LegalSection>

      <LegalSection heading="5. Cross border information">
        <p>
          Portfolios in this product span Nigeria and the United States, so records for an owner in
          one country may describe a property and its residents in another. Your organisation should
          confirm it has a lawful basis for that transfer under the rules of both jurisdictions.
        </p>
      </LegalSection>

      <LegalSection heading="6. Retention">
        <p>
          Tenancy and payment records are kept for as long as your organisation needs them for
          accounting, statutory filing and dispute history. Your organisation sets its own retention
          period and can remove records it no longer needs.
        </p>
      </LegalSection>

      <LegalSection heading="7. Notifications">
        <p>
          Email, SMS, WhatsApp and in app messages are sent only for the triggers enabled in
          Settings, such as rent due, late rent, receipts and lease expiry. Recipients can ask your
          organisation to change or stop these.
        </p>
      </LegalSection>

      <LegalSection heading="8. Requests from tenants, owners and applicants">
        <p>
          People can ask for a copy of the information held about them, ask for a correction, or ask
          for deletion where no legal obligation requires it to be kept. Requests go to the managing
          organisation, which holds the records.
        </p>
      </LegalSection>

      <LegalSection heading="9. Security">
        <p>
          Access requires a signed in session, and every read is filtered by organisation and
          property scope. Write actions are recorded in the audit log so your organisation can see
          who changed what and when.
        </p>
      </LegalSection>

      <LegalSection heading="10. Changes to this policy">
        <p>
          If this policy changes in a way that affects how information is handled, the updated date
          at the top of this page will change and the update will be surfaced in the product.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
