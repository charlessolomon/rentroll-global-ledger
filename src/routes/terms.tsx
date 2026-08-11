import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/legal/LegalPage";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of use | Rentroll" },
      {
        name: "description",
        content:
          "The terms that govern use of Rentroll, the cross border property management workspace for Nigerian and United States portfolios.",
      },
      { property: "og:title", content: "Terms of use | Rentroll" },
      {
        property: "og:description",
        content:
          "How Rentroll may be used, what we are responsible for, and what you agree to as an account holder.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <LegalPage
      title="Terms of use"
      updated="4 August 2026"
      intro="These terms govern your use of Rentroll, a workspace for managing residential property in Nigeria and the United States. By creating an account or using the product on behalf of an organisation, you agree to them."
    >
      <LegalSection heading="1. Who may use Rentroll">
        <p>
          You must be at least eighteen years old and able to enter a binding agreement. If you use
          Rentroll for a company, agency or landlord, you confirm you are authorised to accept these
          terms for that organisation.
        </p>
      </LegalSection>

      <LegalSection heading="2. Your account">
        <p>
          You are responsible for the accuracy of the records you enter, for the people you invite,
          and for keeping sign in details private. Each membership carries a role and a property
          scope, and you should grant only the access a person needs.
        </p>
      </LegalSection>

      <LegalSection heading="3. Rentroll is a ledger, never the wallet">
        <p>
          Rentroll records rent, fees, deposits and payments. It does not hold, move or settle
          funds. Money settles through your own bank or payment processor, and the balances shown
          here are a record of what you have entered or imported.
        </p>
      </LegalSection>

      <LegalSection heading="4. Compliance is yours to meet">
        <p>
          The product surfaces local rules such as stamp duty, agency and caution fee caps,
          statutory registration and notice periods. These prompts are guidance, not legal advice.
          You remain responsible for meeting the obligations of the jurisdiction each property sits
          in.
        </p>
      </LegalSection>

      <LegalSection heading="5. Acceptable use">
        <p>
          Do not use Rentroll to discriminate unlawfully against applicants or tenants, to store
          data you have no right to hold, to attempt to reach another organisation's records, or to
          interfere with the service. Organisational data is separated and must stay that way.
        </p>
      </LegalSection>

      <LegalSection heading="6. Your content">
        <p>
          Property records, tenancy documents, photographs and ledgers you upload remain yours. You
          grant us the limited permission needed to host, display and back up that content so the
          service can function for your team.
        </p>
      </LegalSection>

      <LegalSection heading="7. Availability and change">
        <p>
          We work to keep Rentroll available, but the service is provided as is. Features may change
          as the product develops. Where a change materially affects how you work, we will tell you
          in the product before it takes effect.
        </p>
      </LegalSection>

      <LegalSection heading="8. Ending your use">
        <p>
          You may stop using Rentroll at any time. We may suspend an account that breaches these
          terms. On closure you may export the records held in your organisation.
        </p>
      </LegalSection>

      <LegalSection heading="9. Contact">
        <p>
          Questions about these terms can be sent to the account owner in your organisation, who can
          raise them with us on your behalf.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
