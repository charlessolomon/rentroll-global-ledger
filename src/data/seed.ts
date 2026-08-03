import type {
  Allocation, Application, AuditEntry, Charge, ComplianceTask, Membership, Organisation,
  Ownership, Party, Payment, Property, Tenancy, Unit, User, Vendor, WorkOrder,
} from "@/types";
import { FX } from "./jurisdictions";

const photo = (seed: string) => `https://picsum.photos/seed/${seed}/1200/675`;
const avatar = (seed: string) => `https://picsum.photos/seed/${seed}/400/400`;

// ---------------------------------------------------------------- organisations

export const ORGANISATIONS: Organisation[] = [
  {
    id: "org-ashgrove",
    name: "Ashgrove Estates",
    legalName: "Ashgrove Estates & Property Partners Ltd",
    logoUrl: avatar("ashgrove-logo"),
    brandColor: "#1F5C4A",
    country: "NG",
    jurisdictions: ["NG-LA", "US-TX", "US-FL"],
    reportingCurrency: "NGN",
    licence: {
      body: "LASRERA",
      registrationNumber: "LSR/2024/00918",
      expiresOn: "2026-10-14",
    },
    supportEmail: "care@ashgroveestates.ng",
    supportPhone: "+234 802 449 1180",
  },
  {
    id: "org-katampe",
    name: "Katampe Realty",
    legalName: "Katampe Realty Services Ltd",
    logoUrl: avatar("katampe-logo"),
    brandColor: "#8A4B22",
    country: "NG",
    jurisdictions: ["NG-FCT"],
    reportingCurrency: "NGN",
    supportEmail: "hello@katamperealty.ng",
    supportPhone: "+234 809 220 7741",
  },
];

// ---------------------------------------------------------------- users & access

export const USERS: User[] = [
  { id: "u-ada", name: "Adaeze Nwankwo", email: "adaeze@ashgroveestates.ng", phone: "+234 802 100 2201", avatarUrl: avatar("adaeze"), userClass: "INTERNAL" },
  { id: "u-segun", name: "Segun Oyelaran", email: "segun@ashgroveestates.ng", phone: "+234 803 552 8890", avatarUrl: avatar("segun"), userClass: "INTERNAL" },
  { id: "u-marissa", name: "Marissa Cole", email: "marissa@ashgroveestates.com", phone: "+1 713 555 0148", avatarUrl: avatar("marissa"), userClass: "INTERNAL" },
  { id: "u-bode", name: "Bode Ilesanmi", email: "bode@ashgroveestates.ng", phone: "+234 806 771 3320", avatarUrl: avatar("bode"), userClass: "INTERNAL" },
  { id: "u-tolu", name: "Tolu Adebayo", email: "tolu.adebayo@gmail.com", phone: "+1 832 555 0119", avatarUrl: avatar("tolu"), userClass: "EXTERNAL" },
  { id: "u-chika", name: "Chika Umeh", email: "chika.umeh@outlook.com", phone: "+234 812 908 4410", avatarUrl: avatar("chika"), userClass: "EXTERNAL" },
  { id: "u-dan", name: "Daniel Okafor", email: "dan.okafor@ashgroveestates.ng", phone: "+234 807 665 2210", avatarUrl: avatar("danielfield"), userClass: "INTERNAL" },
];

export const MEMBERSHIPS: Membership[] = [
  { id: "m-1", organisationId: "org-ashgrove", userId: "u-ada", roleKey: "admin", scopePropertyIds: null, title: "Managing Partner", active: true },
  { id: "m-2", organisationId: "org-ashgrove", userId: "u-segun", roleKey: "agent", scopePropertyIds: ["p-adeniyi", "p-lekki"], title: "Letting Agent, Lagos", active: true },
  { id: "m-3", organisationId: "org-ashgrove", userId: "u-marissa", roleKey: "finance", scopePropertyIds: null, title: "Finance Lead", active: true },
  { id: "m-4", organisationId: "org-ashgrove", userId: "u-bode", roleKey: "manager", scopePropertyIds: null, title: "Portfolio Manager", active: true },
  { id: "m-5", organisationId: "org-ashgrove", userId: "u-dan", roleKey: "field", scopePropertyIds: ["p-adeniyi", "p-lekki"], title: "Caretaker", active: true },
  { id: "m-6", organisationId: "org-ashgrove", userId: "u-tolu", roleKey: "owner", scopePropertyIds: ["p-adeniyi"], active: true },
  { id: "m-7", organisationId: "org-ashgrove", userId: "u-chika", roleKey: "tenant", scopePropertyIds: ["p-lekki"], active: true },
  { id: "m-8", organisationId: "org-katampe", userId: "u-ada", roleKey: "manager", scopePropertyIds: null, title: "Consulting Manager", active: true },
];

// ---------------------------------------------------------------- properties

export const PROPERTIES: Property[] = [
  {
    id: "p-adeniyi", organisationId: "org-ashgrove", name: "Adeniyi Jones Apartments",
    addressLine: "14 Adeniyi Jones Avenue", city: "Ikeja", region: "Lagos", jurisdictionCode: "NG-LA",
    propertyType: "apartment_block", coverPhotoUrl: photo("adeniyi-cover"),
    gallery: [photo("adeniyi-1"), photo("adeniyi-2"), photo("adeniyi-3"), photo("adeniyi-4")],
    yearBuilt: 2019,
    description: "Six serviced three-bedroom flats behind a gated compound, with borehole, inverter backup and 24-hour security.",
    applicationFeeMode: "none", applicationSlug: "adeniyi-jones",
  },
  {
    id: "p-lekki", organisationId: "org-ashgrove", name: "Lekki Phase 1 Terraces",
    addressLine: "3 Fola Osibo Close", city: "Lekki", region: "Lagos", jurisdictionCode: "NG-LA",
    propertyType: "terrace", coverPhotoUrl: photo("lekki-cover"),
    gallery: [photo("lekki-1"), photo("lekki-2"), photo("lekki-3")],
    yearBuilt: 2021,
    description: "Four four-bedroom terraces with a shared courtyard, fitted kitchens and a dedicated estate service charge.",
    applicationFeeMode: "fixed", applicationFee: { amount: 25000, currency: "NGN" }, applicationSlug: "lekki-terraces",
  },
  {
    id: "p-shepherd", organisationId: "org-ashgrove", name: "Heights on Shepherd",
    addressLine: "2210 N Shepherd Drive", city: "Houston", region: "Texas", jurisdictionCode: "US-TX",
    propertyType: "condo", coverPhotoUrl: photo("shepherd-cover"),
    gallery: [photo("shepherd-1"), photo("shepherd-2"), photo("shepherd-3")],
    yearBuilt: 2016,
    description: "Eight-unit mid-rise near the Heights bike trail. Covered parking, in-unit laundry, monthly leases.",
    applicationFeeMode: "fixed", applicationFee: { amount: 55, currency: "USD" }, applicationSlug: "heights-shepherd",
  },
  {
    id: "p-brickell", organisationId: "org-ashgrove", name: "Brickell Bay Lofts",
    addressLine: "801 Brickell Bay Drive", city: "Miami", region: "Florida", jurisdictionCode: "US-FL",
    propertyType: "condo", coverPhotoUrl: photo("brickell-cover"),
    gallery: [photo("brickell-1"), photo("brickell-2"), photo("brickell-3")],
    yearBuilt: 2013,
    description: "Two waterfront loft condos let furnished on twelve-month terms, with building concierge and pool deck.",
    applicationFeeMode: "custom", applicationFee: { amount: 75, currency: "USD" }, applicationSlug: "brickell-bay",
  },
  {
    id: "p-katampe", organisationId: "org-katampe", name: "Katampe Courtyard",
    addressLine: "9 Diplomatic Drive", city: "Abuja", region: "FCT", jurisdictionCode: "NG-FCT",
    propertyType: "duplex", coverPhotoUrl: photo("katampe-cover"),
    gallery: [photo("katampe-1"), photo("katampe-2")],
    yearBuilt: 2020,
    description: "Three semi-detached duplexes on the Katampe extension ridge.",
    applicationFeeMode: "none", applicationSlug: "katampe-courtyard",
  },
];

export const UNITS: Unit[] = [
  { id: "un-ad-1", organisationId: "org-ashgrove", propertyId: "p-adeniyi", label: "Flat 1A", bedrooms: 3, bathrooms: 3, sizeSqm: 140, marketRent: { amount: 7200000, currency: "NGN" }, rentCycle: "annual", photos: [photo("ad1a-1"), photo("ad1a-2")], amenities: ["Inverter", "Borehole", "Fitted kitchen"], status: "occupied" },
  { id: "un-ad-2", organisationId: "org-ashgrove", propertyId: "p-adeniyi", label: "Flat 1B", bedrooms: 3, bathrooms: 3, sizeSqm: 140, marketRent: { amount: 7200000, currency: "NGN" }, rentCycle: "annual", photos: [photo("ad1b-1")], amenities: ["Inverter", "Borehole"], status: "vacant" },
  { id: "un-ad-3", organisationId: "org-ashgrove", propertyId: "p-adeniyi", label: "Flat 2A", bedrooms: 3, bathrooms: 2, sizeSqm: 132, marketRent: { amount: 6800000, currency: "NGN" }, rentCycle: "annual", photos: [photo("ad2a-1")], amenities: ["Inverter"], status: "occupied" },
  { id: "un-lk-1", organisationId: "org-ashgrove", propertyId: "p-lekki", label: "Terrace 1", bedrooms: 4, bathrooms: 4, sizeSqm: 210, marketRent: { amount: 12000000, currency: "NGN" }, rentCycle: "annual", photos: [photo("lk1-1"), photo("lk1-2")], amenities: ["BQ", "Solar", "Estate security"], status: "occupied" },
  { id: "un-lk-2", organisationId: "org-ashgrove", propertyId: "p-lekki", label: "Terrace 2", bedrooms: 4, bathrooms: 4, sizeSqm: 210, marketRent: { amount: 12000000, currency: "NGN" }, rentCycle: "annual", photos: [photo("lk2-1")], amenities: ["BQ", "Solar"], status: "notice" },
  { id: "un-sh-1", organisationId: "org-ashgrove", propertyId: "p-shepherd", label: "Unit 204", bedrooms: 2, bathrooms: 2, sizeSqm: 96, marketRent: { amount: 2150, currency: "USD" }, rentCycle: "monthly", photos: [photo("sh204-1"), photo("sh204-2")], amenities: ["In-unit laundry", "Covered parking"], status: "occupied" },
  { id: "un-sh-2", organisationId: "org-ashgrove", propertyId: "p-shepherd", label: "Unit 305", bedrooms: 1, bathrooms: 1, sizeSqm: 68, marketRent: { amount: 1690, currency: "USD" }, rentCycle: "monthly", photos: [photo("sh305-1")], amenities: ["Balcony"], status: "vacant" },
  { id: "un-bk-1", organisationId: "org-ashgrove", propertyId: "p-brickell", label: "Loft 1802", bedrooms: 2, bathrooms: 2, sizeSqm: 104, marketRent: { amount: 3400, currency: "USD" }, rentCycle: "monthly", photos: [photo("bk1802-1"), photo("bk1802-2")], amenities: ["Bay view", "Furnished", "Pool deck"], status: "occupied" },
  { id: "un-kt-1", organisationId: "org-katampe", propertyId: "p-katampe", label: "Duplex A", bedrooms: 5, bathrooms: 5, marketRent: { amount: 15000000, currency: "NGN" }, rentCycle: "annual", photos: [photo("kt-a1")], amenities: ["BQ"], status: "occupied" },
];

// ---------------------------------------------------------------- people

export const PARTIES: Party[] = [
  { id: "pa-tolu", organisationId: "org-ashgrove", userId: "u-tolu", name: "Tolu Adebayo", email: "tolu.adebayo@gmail.com", phone: "+1 832 555 0119", avatarUrl: avatar("tolu"), stage: "owner", country: "US", reportingCurrency: "USD", employer: "Baker Hughes, Houston" },
  { id: "pa-funmi", organisationId: "org-ashgrove", userId: undefined as unknown as string, name: "Funmilayo Bakare", email: "funmi.bakare@yahoo.com", phone: "+234 805 331 0092", avatarUrl: avatar("funmi"), stage: "owner", country: "NG", reportingCurrency: "NGN" },
  { id: "pa-chika", organisationId: "org-ashgrove", userId: "u-chika", name: "Chika Umeh", email: "chika.umeh@outlook.com", phone: "+234 812 908 4410", avatarUrl: avatar("chika"), stage: "tenant", country: "NG", employer: "Sterling Bank", monthlyIncome: { amount: 1650000, currency: "NGN" } },
  { id: "pa-ibrahim", organisationId: "org-ashgrove", name: "Ibrahim Suleiman", email: "i.suleiman@gmail.com", phone: "+234 806 442 7719", avatarUrl: avatar("ibrahim"), stage: "tenant", country: "NG", employer: "MTN Nigeria", monthlyIncome: { amount: 2100000, currency: "NGN" } },
  { id: "pa-jordan", organisationId: "org-ashgrove", name: "Jordan Reyes", email: "jordan.reyes@gmail.com", phone: "+1 713 555 0192", avatarUrl: avatar("jordan"), stage: "tenant", country: "US", employer: "Memorial Hermann", monthlyIncome: { amount: 7400, currency: "USD" } },
  { id: "pa-alicia", organisationId: "org-ashgrove", name: "Alicia Fontaine", email: "alicia.f@gmail.com", phone: "+1 305 555 0177", avatarUrl: avatar("alicia"), stage: "tenant", country: "US", employer: "Royal Caribbean", monthlyIncome: { amount: 9200, currency: "USD" } },
  { id: "pa-nkem", organisationId: "org-ashgrove", name: "Nkem Eze", email: "nkem.eze@gmail.com", phone: "+234 809 118 2245", avatarUrl: avatar("nkem"), stage: "applicant", country: "NG", employer: "Andela", monthlyIncome: { amount: 1900000, currency: "NGN" } },
];

export const OWNERSHIPS: Ownership[] = [
  { id: "ow-1", organisationId: "org-ashgrove", partyId: "pa-tolu", propertyId: "p-adeniyi", sharePercent: 65, from: "2019-06-01" },
  { id: "ow-2", organisationId: "org-ashgrove", partyId: "pa-funmi", propertyId: "p-adeniyi", sharePercent: 35, from: "2019-06-01" },
  { id: "ow-3", organisationId: "org-ashgrove", partyId: "pa-funmi", propertyId: "p-lekki", sharePercent: 100, from: "2021-03-01" },
  { id: "ow-4", organisationId: "org-ashgrove", partyId: "pa-tolu", propertyId: "p-shepherd", sharePercent: 100, from: "2016-09-01" },
];

// ---------------------------------------------------------------- tenancies

export const TENANCIES: Tenancy[] = [
  {
    id: "t-ad1a", organisationId: "org-ashgrove", propertyId: "p-adeniyi", unitId: "un-ad-1", partyId: "pa-ibrahim",
    rent: { amount: 7200000, currency: "NGN" }, rentCycle: "annual", startDate: "2025-11-01", endDate: "2026-10-31",
    status: "active", depositHeld: { amount: 600000, currency: "NGN" },
    registration: { body: "LASRERA", status: "registered", reference: "LSR/T/2025/44120", submittedOn: "2025-11-18" },
  },
  {
    id: "t-lk1", organisationId: "org-ashgrove", propertyId: "p-lekki", unitId: "un-lk-1", partyId: "pa-chika",
    rent: { amount: 12000000, currency: "NGN" }, rentCycle: "annual", startDate: "2025-09-15", endDate: "2026-09-14",
    status: "active", depositHeld: { amount: 1000000, currency: "NGN" },
    registration: { body: "LASRERA", status: "submitted", reference: "LSR/T/2025/51902", submittedOn: "2026-07-02" },
  },
  {
    id: "t-sh204", organisationId: "org-ashgrove", propertyId: "p-shepherd", unitId: "un-sh-1", partyId: "pa-jordan",
    rent: { amount: 2150, currency: "USD" }, rentCycle: "monthly", startDate: "2026-01-01", endDate: "2026-12-31",
    status: "active", depositHeld: { amount: 2150, currency: "USD" },
  },
  {
    id: "t-bk1802", organisationId: "org-ashgrove", propertyId: "p-brickell", unitId: "un-bk-1", partyId: "pa-alicia",
    rent: { amount: 3400, currency: "USD" }, rentCycle: "monthly", startDate: "2025-10-01", endDate: "2026-09-30",
    status: "expiring", depositHeld: { amount: 3400, currency: "USD" },
  },
];

export const CHARGES: Charge[] = [
  { id: "c-1", organisationId: "org-ashgrove", tenancyId: "t-ad1a", propertyIdRef: undefined, kind: "rent", label: "Annual rent 01 Nov 2025 – 31 Oct 2026", amount: { amount: 7200000, currency: "NGN" }, dueDate: "2025-11-01", periodStart: "2025-11-01", periodEnd: "2026-10-31", refundable: false, status: "paid", paidAmount: 7200000 } as unknown as Charge,
  { id: "c-2", organisationId: "org-ashgrove", tenancyId: "t-ad1a", kind: "service_charge", feeTypeKey: "service_charge", label: "Service charge 2026", amount: { amount: 600000, currency: "NGN" }, dueDate: "2026-07-01", refundable: false, status: "overdue", paidAmount: 200000 },
  { id: "c-3", organisationId: "org-ashgrove", tenancyId: "t-lk1", kind: "rent", label: "Annual rent 15 Sep 2025 – 14 Sep 2026", amount: { amount: 12000000, currency: "NGN" }, dueDate: "2025-09-15", periodStart: "2025-09-15", periodEnd: "2026-09-14", refundable: false, status: "paid", paidAmount: 12000000 },
  { id: "c-4", organisationId: "org-ashgrove", tenancyId: "t-lk1", kind: "rent", label: "Annual rent 15 Sep 2026 – 14 Sep 2027", amount: { amount: 12600000, currency: "NGN" }, dueDate: "2026-09-15", periodStart: "2026-09-15", periodEnd: "2027-09-14", refundable: false, status: "due", paidAmount: 0 },
  { id: "c-5", organisationId: "org-ashgrove", tenancyId: "t-sh204", kind: "rent", label: "Rent — August 2026", amount: { amount: 2150, currency: "USD" }, dueDate: "2026-08-01", periodStart: "2026-08-01", periodEnd: "2026-08-31", refundable: false, status: "due", paidAmount: 0 },
  { id: "c-6", organisationId: "org-ashgrove", tenancyId: "t-sh204", kind: "rent", label: "Rent — July 2026", amount: { amount: 2150, currency: "USD" }, dueDate: "2026-07-01", periodStart: "2026-07-01", periodEnd: "2026-07-31", refundable: false, status: "paid", paidAmount: 2150 },
  { id: "c-7", organisationId: "org-ashgrove", tenancyId: "t-bk1802", kind: "rent", label: "Rent — July 2026", amount: { amount: 3400, currency: "USD" }, dueDate: "2026-07-01", refundable: false, status: "part_paid", paidAmount: 1700 },
];

export const PAYMENTS: Payment[] = [
  { id: "pm-1", organisationId: "org-ashgrove", tenancyId: "t-ad1a", partyId: "pa-ibrahim", amount: { amount: 7200000, currency: "NGN" }, receivedOn: "2025-10-28", method: "transfer", reference: "TRF-7741-AD1A", recordedByUserId: "u-segun" },
  { id: "pm-2", organisationId: "org-ashgrove", tenancyId: "t-ad1a", partyId: "pa-ibrahim", amount: { amount: 200000, currency: "NGN" }, receivedOn: "2026-07-14", method: "pos", reference: "POS-2210-AD1A", recordedByUserId: "u-segun" },
  { id: "pm-3", organisationId: "org-ashgrove", tenancyId: "t-lk1", partyId: "pa-chika", amount: { amount: 12000000, currency: "NGN" }, receivedOn: "2025-09-10", method: "transfer", reference: "TRF-5510-LK1", recordedByUserId: "u-ada" },
  { id: "pm-4", organisationId: "org-ashgrove", tenancyId: "t-sh204", partyId: "pa-jordan", amount: { amount: 2150, currency: "USD" }, receivedOn: "2026-07-01", method: "ach", reference: "ACH-88213", recordedByUserId: "u-marissa" },
  { id: "pm-5", organisationId: "org-ashgrove", tenancyId: "t-bk1802", partyId: "pa-alicia", amount: { amount: 1700, currency: "USD" }, receivedOn: "2026-07-03", method: "card", reference: "CRD-40192", recordedByUserId: "u-marissa" },
];

export const ALLOCATIONS: Allocation[] = [
  { id: "al-1", organisationId: "org-ashgrove", paymentId: "pm-1", chargeId: "c-1", amount: 7200000 },
  { id: "al-2", organisationId: "org-ashgrove", paymentId: "pm-2", chargeId: "c-2", amount: 200000 },
  { id: "al-3", organisationId: "org-ashgrove", paymentId: "pm-3", chargeId: "c-3", amount: 12000000 },
  { id: "al-4", organisationId: "org-ashgrove", paymentId: "pm-4", chargeId: "c-6", amount: 2150 },
  { id: "al-5", organisationId: "org-ashgrove", paymentId: "pm-5", chargeId: "c-7", amount: 1700 },
];

// ---------------------------------------------------------------- operations

export const VENDORS: Vendor[] = [
  { id: "v-1", organisationId: "org-ashgrove", name: "Rotimi Plumbing Works", trade: "Plumbing", phone: "+234 803 220 9911", avatarUrl: avatar("rotimi"), rate: { amount: 45000, currency: "NGN" }, jobsCompleted: 34 },
  { id: "v-2", organisationId: "org-ashgrove", name: "BrightSpark Electrical", trade: "Electrical", phone: "+234 805 771 2280", avatarUrl: avatar("brightspark"), rate: { amount: 60000, currency: "NGN" }, jobsCompleted: 21 },
  { id: "v-3", organisationId: "org-ashgrove", name: "Gulf Coast HVAC", trade: "HVAC", phone: "+1 713 555 0110", avatarUrl: avatar("gulfcoast"), rate: { amount: 165, currency: "USD" }, jobsCompleted: 12 },
];

export const WORK_ORDERS: WorkOrder[] = [
  { id: "wo-1", organisationId: "org-ashgrove", propertyId: "p-adeniyi", unitId: "un-ad-1", title: "Kitchen tap leaking", description: "Steady drip under the sink, cabinet base is damp.", category: "Plumbing", urgency: "normal", status: "assigned", photos: [photo("wo1-1")], vendorId: "v-1", reportedOn: "2026-07-28", reportedByPartyId: "pa-ibrahim" },
  { id: "wo-2", organisationId: "org-ashgrove", propertyId: "p-lekki", unitId: "un-lk-1", title: "Generator not starting", description: "Backup generator fails to crank after outage.", category: "Electrical", urgency: "high", status: "open", photos: [photo("wo2-1")], reportedOn: "2026-08-01", reportedByPartyId: "pa-chika" },
  { id: "wo-3", organisationId: "org-ashgrove", propertyId: "p-shepherd", unitId: "un-sh-1", title: "AC not cooling", description: "Unit blows warm air in the afternoon.", category: "HVAC", urgency: "high", status: "in_progress", photos: [photo("wo3-1")], vendorId: "v-3", cost: { amount: 320, currency: "USD" }, reportedOn: "2026-07-30", reportedByPartyId: "pa-jordan" },
];

export const APPLICATIONS: Application[] = [
  { id: "ap-1", organisationId: "org-ashgrove", propertyId: "p-lekki", unitId: "un-lk-2", partyId: "pa-nkem", submittedOn: "2026-07-29", status: "in_review", feeStatus: "paid", identityVerified: true },
  { id: "ap-2", organisationId: "org-ashgrove", propertyId: "p-shepherd", unitId: "un-sh-2", partyId: "pa-jordan", status: "incomplete", feeStatus: "unpaid" },
];

export const COMPLIANCE_TASKS: ComplianceTask[] = [
  { id: "ct-1", organisationId: "org-ashgrove", jurisdictionCode: "NG-LA", tenancyId: "t-lk1", label: "Stamp duty paid on tenancy agreement", helpKey: "stamp_duty", status: "overdue", ownerUserId: "u-ada", dueDate: "2026-07-20" },
  { id: "ct-2", organisationId: "org-ashgrove", jurisdictionCode: "NG-LA", tenancyId: "t-lk1", label: "LASRERA registration submitted", status: "in_progress", ownerUserId: "u-segun", dueDate: "2026-08-15" },
  { id: "ct-3", organisationId: "org-ashgrove", jurisdictionCode: "US-FL", tenancyId: "t-bk1802", label: "Deposit held in a separate account", status: "done", ownerUserId: "u-marissa" },
];

export const AUDIT_ENTRIES: AuditEntry[] = [
  { id: "au-1", organisationId: "org-ashgrove", userId: "u-segun", action: "payment.record", recordType: "Payment", recordId: "pm-2", at: "2026-07-14T09:22:00Z" },
  { id: "au-2", organisationId: "org-ashgrove", userId: "u-marissa", action: "statement.send", recordType: "OwnerStatement", recordId: "os-1", at: "2026-07-31T16:05:00Z" },
];

export const FX_RATE = FX;
