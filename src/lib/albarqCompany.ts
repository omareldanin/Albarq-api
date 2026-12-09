/** Albarq's own company: some rules (like hiding the treasury) apply only there. */
export const ALBARQ_COMPANY_ID = 16;

export const isAlbarqCompany = (companyID?: number | null) => Number(companyID) === ALBARQ_COMPANY_ID;
