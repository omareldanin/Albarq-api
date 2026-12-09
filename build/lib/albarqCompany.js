"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAlbarqCompany = exports.ALBARQ_COMPANY_ID = void 0;
/** Albarq's own company: some rules (like hiding the treasury) apply only there. */
exports.ALBARQ_COMPANY_ID = 16;
const isAlbarqCompany = (companyID) => Number(companyID) === exports.ALBARQ_COMPANY_ID;
exports.isAlbarqCompany = isAlbarqCompany;
//# sourceMappingURL=albarqCompany.js.map