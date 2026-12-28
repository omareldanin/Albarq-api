"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const express_1 = require("express");
const isAutherized_1 = require("../../middlewares/isAutherized");
const isLoggedIn_1 = require("../../middlewares/isLoggedIn");
const upload_1 = require("../../middlewares/upload");
const employeeWallets_controller_1 = require("./employeeWallets.controller");
const router = (0, express_1.Router)();
const controller = new employeeWallets_controller_1.EmployeeWalletsController();
const authorize = (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.COMPANY_MANAGER, client_1.EmployeeRole.BRANCH_MANAGER]);
// Balances carried between reports (رصيد مرحّل): left when a report was paid out / received
// from a wallet for another amount; the party's next report adds them.
router.get("/report-balances/preview", isLoggedIn_1.isLoggedIn, controller.getReportBalancePreview);
// The user's own: a delivery agent's balances, or a branch manager's branch's (app «المحاسبة»).
router.get("/report-balances/mine", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.DELIVERY_AGENT, client_1.EmployeeRole.BRANCH_MANAGER]), controller.getMyReportBalances
/* #swagger.tags = ['Employee Wallets'] */
);
router.get("/report-balances", isLoggedIn_1.isLoggedIn, authorize, controller.getReportBalances
/* #swagger.tags = ['Employee Wallets']
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'open'}
   #swagger.parameters['type'] = {in: 'query', type: 'string', enum: ['CLIENT', 'BRANCH', 'COMPANY', 'DELIVERY_AGENT', 'EMPLOYEE']} */
);
// Wallets that can be chosen when creating a report (optional).
router.get("/employee-wallets/selectable", isLoggedIn_1.isLoggedIn, controller.getSelectableWallets);
// Reports transferred to a wallet: its owner pays them out / receives them and prints a receipt.
router.get("/employee-wallets/mine/:walletID/reports", isLoggedIn_1.isLoggedIn, controller.getOwnReports);
router.post("/employee-wallets/mine/:walletID/reports/:transactionID/settle", isLoggedIn_1.isLoggedIn, controller.settleOwnReport);
router.get("/employee-wallets/mine/:walletID/reports/:transactionID/receipt", isLoggedIn_1.isLoggedIn, controller.getOwnReportReceipt);
// Managers can see them and print the receipt, but only the owner settles.
router.get("/employee-wallets/:walletID/reports", isLoggedIn_1.isLoggedIn, authorize, controller.getReports);
// PDF of the tab's list (status: pending | settled | all), for the owner and for managers.
router.get("/employee-wallets/mine/:walletID/reports/pdf", isLoggedIn_1.isLoggedIn, controller.exportOwnReportsPDF);
router.get("/employee-wallets/:walletID/reports/pdf", isLoggedIn_1.isLoggedIn, authorize, controller.exportReportsPDF);
router.get("/employee-wallets/:walletID/reports/:transactionID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getReportReceipt);
// Client loans (صرف سلفة) and amounts received from clients (استلام مبلغ) through a wallet.
// Only the owner records or cancels them; managers can see them and print the receipt.
router.get("/employee-wallets/mine/:walletID/client-loans/clients", isLoggedIn_1.isLoggedIn, controller.searchOwnWalletClients
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Clients of the wallet branch, searched by name or phone.'
   #swagger.parameters['search'] = {in: 'query', type: 'string'} */
);
router.get("/employee-wallets/mine/:walletID/client-loans/clients/:clientID/balance", isLoggedIn_1.isLoggedIn, controller.getOwnWalletClientBalance
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Open loans and received amounts of the client: what its next delivered report deducts and adds.' */
);
router
    .route("/employee-wallets/mine/:walletID/client-loans")
    .get(isLoggedIn_1.isLoggedIn, controller.getOwnClientLoans
/* #swagger.tags = ['Employee Wallets']
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'all'}
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['LOAN', 'CREDIT']} */
)
    .post(isLoggedIn_1.isLoggedIn, upload_1.upload.none(), controller.createOwnClientLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.summary = 'Pay a loan to a client (LOAN) or receive an amount from a client (CREDIT)'
   #swagger.description = 'Done at once: LOAN takes the amount from the available balance (refused if not enough) and is deducted from the client next delivered report; CREDIT adds it to the available balance and to the client next delivered report. Clients of the wallet branch only.'
   #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['kind', 'clientID', 'amount'], properties: {kind: {type: 'string', enum: ['LOAN', 'CREDIT']}, clientID: {type: 'integer'}, amount: {type: 'number'}, note: {type: 'string', maxLength: 300}}}}}} */
);
router.delete("/employee-wallets/mine/:walletID/client-loans/:loanID", isLoggedIn_1.isLoggedIn, controller.cancelOwnClientLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Cancel one that no report counted yet; the wallet balance is reversed.' */
);
router.get("/employee-wallets/mine/:walletID/client-loans/:loanID/receipt", isLoggedIn_1.isLoggedIn, controller.getOwnClientLoanReceipt);
router.get("/employee-wallets/:walletID/client-loans", isLoggedIn_1.isLoggedIn, authorize, controller.getClientLoans);
// PDF of the tab's list (status: open | settled | all, kind optional).
router.get("/employee-wallets/mine/:walletID/client-loans/pdf", isLoggedIn_1.isLoggedIn, controller.exportOwnClientLoansPDF);
router.get("/employee-wallets/:walletID/client-loans/pdf", isLoggedIn_1.isLoggedIn, authorize, controller.exportClientLoansPDF);
router.get("/employee-wallets/:walletID/client-loans/:loanID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getClientLoanReceipt);
// Treasury page: payouts to / receipts from branches, through all wallets and the treasury.
// Managers can also pay a branch / receive from it through the treasury (like a wallet).
router.get("/branch-loans/branches", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryLoanBranches);
router.post("/branch-loans", isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.createTreasuryBranchLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.summary = 'Pay a branch (TO_BRANCH) or receive from it (FROM_BRANCH) through the treasury'
   #swagger.description = 'A treasury WITHDRAW / DEPOSIT (main treasury for company managers, the manager branch otherwise) and the entry. From the main branch it is deducted from the branch next report drawn by the main branch (payouts from وارد, receipts from صادر); other branches deal with their child branches, recorded only.'
   #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['kind', 'branchID', 'amount'], properties: {kind: {type: 'string', enum: ['TO_BRANCH', 'FROM_BRANCH']}, branchID: {type: 'integer'}, amount: {type: 'number'}, note: {type: 'string', maxLength: 300}}}}}} */
);
router.delete("/branch-loans/:entryID", isLoggedIn_1.isLoggedIn, authorize, controller.cancelTreasuryBranchLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Cancel a treasury entry no report deducted yet (its treasury movement is deleted). Wallet entries are cancelled by the wallet owner.' */
);
router.get("/branch-loans", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryBranchLoans
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Payouts to (TO_BRANCH) and receipts from (FROM_BRANCH) branches through employee wallets. Company managers: the whole company; branch managers: entries with their branch or from their branch wallets. open = deductible entries not deducted yet; the open totals follow the other filters.'
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'all'}
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['TO_BRANCH', 'FROM_BRANCH']}
   #swagger.parameters['branch_id'] = {in: 'query', type: 'integer'} */
);
router.get("/branch-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryBranchLoanReceipt);
// Treasury page: payouts to (سلفة) / receipts from (استلام) partner companies, through all wallets
// and the treasury. Counted in the partner's next delivered company report.
router.get("/company-loans/companies", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryLoanCompanies);
router.get("/company-loans/companies/:companyID/balance", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryCompanyBalance);
router.post("/company-loans", isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.createTreasuryCompanyLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.summary = 'Pay a partner company a loan (TO_COMPANY) or receive an amount from it (FROM_COMPANY) through the treasury'
   #swagger.description = 'A treasury WITHDRAW / DEPOSIT (main treasury for company managers, the manager branch otherwise) and the entry. The partner company next delivered company report deducts TO_COMPANY and adds FROM_COMPANY.'
   #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['kind', 'companyID', 'amount'], properties: {kind: {type: 'string', enum: ['TO_COMPANY', 'FROM_COMPANY']}, companyID: {type: 'integer'}, amount: {type: 'number'}, note: {type: 'string', maxLength: 300}}}}}} */
);
router.delete("/company-loans/:entryID", isLoggedIn_1.isLoggedIn, authorize, controller.cancelTreasuryCompanyLoan);
router.get("/company-loans", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryCompanyLoans
/* #swagger.tags = ['Employee Wallets']
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'all'}
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['TO_COMPANY', 'FROM_COMPANY']}
   #swagger.parameters['company_id'] = {in: 'query', type: 'integer'} */
);
router.get("/company-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getTreasuryCompanyLoanReceipt);
// Payouts to (TO_COMPANY) and receipts from (FROM_COMPANY) a partner company through a wallet.
// Main-branch wallets only add them; the owner cancels them, managers can see them and print receipts.
router.get("/employee-wallets/mine/:walletID/company-loans/companies", isLoggedIn_1.isLoggedIn, controller.searchOwnWalletCompanies);
router.get("/employee-wallets/mine/:walletID/company-loans/companies/:companyID/balance", isLoggedIn_1.isLoggedIn, controller.getOwnWalletCompanyBalance);
router.get("/employee-wallets/mine/:walletID/company-loans/pdf", isLoggedIn_1.isLoggedIn, controller.exportOwnCompanyLoansPDF);
router
    .route("/employee-wallets/mine/:walletID/company-loans")
    .get(isLoggedIn_1.isLoggedIn, controller.getOwnCompanyLoans
/* #swagger.tags = ['Employee Wallets']
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'all'}
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['TO_COMPANY', 'FROM_COMPANY']} */
)
    .post(isLoggedIn_1.isLoggedIn, upload_1.upload.none(), controller.createOwnCompanyLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.summary = 'Pay a partner company a loan (TO_COMPANY) or receive an amount from it (FROM_COMPANY)'
   #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['kind', 'companyID', 'amount'], properties: {kind: {type: 'string', enum: ['TO_COMPANY', 'FROM_COMPANY']}, companyID: {type: 'integer'}, amount: {type: 'number'}, note: {type: 'string', maxLength: 300}}}}}} */
);
router.delete("/employee-wallets/mine/:walletID/company-loans/:entryID", isLoggedIn_1.isLoggedIn, controller.cancelOwnCompanyLoan);
router.get("/employee-wallets/mine/:walletID/company-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, controller.getOwnCompanyLoanReceipt);
router.get("/employee-wallets/:walletID/company-loans", isLoggedIn_1.isLoggedIn, authorize, controller.getCompanyLoans);
router.get("/employee-wallets/:walletID/company-loans/pdf", isLoggedIn_1.isLoggedIn, authorize, controller.exportCompanyLoansPDF);
router.get("/employee-wallets/:walletID/company-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getCompanyLoanReceipt);
// Payouts to (TO_BRANCH) and receipts from (FROM_BRANCH) a branch through a wallet.
// Main-branch wallets: every branch, deducted from its next report drawn by the main branch
// (receipts from صادر, payouts from وارد). Other wallets: their child branches, recorded only.
router.get("/employee-wallets/mine/:walletID/branch-loans/branches", isLoggedIn_1.isLoggedIn, controller.searchOwnWalletBranches
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Branches the wallet may pay or receive from; deductible tells whether its entries are deducted from branch reports.'
   #swagger.parameters['search'] = {in: 'query', type: 'string'} */
);
router.get("/employee-wallets/mine/:walletID/branch-loans/branches/:branchID/balance", isLoggedIn_1.isLoggedIn, controller.getOwnWalletBranchBalance);
router
    .route("/employee-wallets/mine/:walletID/branch-loans")
    .get(isLoggedIn_1.isLoggedIn, controller.getOwnBranchLoans
/* #swagger.tags = ['Employee Wallets']
   #swagger.parameters['status'] = {in: 'query', type: 'string', enum: ['open', 'settled', 'all'], default: 'all'}
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['TO_BRANCH', 'FROM_BRANCH']} */
)
    .post(isLoggedIn_1.isLoggedIn, upload_1.upload.none(), controller.createOwnBranchLoan
/* #swagger.tags = ['Employee Wallets']
   #swagger.summary = 'Pay a branch (TO_BRANCH) or receive from a branch (FROM_BRANCH)'
   #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['kind', 'branchID', 'amount'], properties: {kind: {type: 'string', enum: ['TO_BRANCH', 'FROM_BRANCH']}, branchID: {type: 'integer'}, amount: {type: 'number'}, note: {type: 'string', maxLength: 300}}}}}} */
);
router.delete("/employee-wallets/mine/:walletID/branch-loans/:entryID", isLoggedIn_1.isLoggedIn, controller.cancelOwnBranchLoan);
router.get("/employee-wallets/mine/:walletID/branch-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, controller.getOwnBranchLoanReceipt);
router.get("/employee-wallets/:walletID/branch-loans", isLoggedIn_1.isLoggedIn, authorize, controller.getBranchLoans);
// PDF of the tab's list (status: open | settled | all, kind optional).
router.get("/employee-wallets/mine/:walletID/branch-loans/pdf", isLoggedIn_1.isLoggedIn, controller.exportOwnBranchLoansPDF);
router.get("/employee-wallets/:walletID/branch-loans/pdf", isLoggedIn_1.isLoggedIn, authorize, controller.exportBranchLoansPDF);
router.get("/employee-wallets/:walletID/branch-loans/:entryID/receipt", isLoggedIn_1.isLoggedIn, authorize, controller.getBranchLoanReceipt);
router.get("/employee-wallets/mine/:walletID/targets", isLoggedIn_1.isLoggedIn, controller.getOwnWalletTargets
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Search names of eligible transaction targets in the wallet company.'
   #swagger.parameters['kind'] = {in: 'query', type: 'string', enum: ['branch', 'client'], required: true}
   #swagger.parameters['search'] = {in: 'query', type: 'string'}
   #swagger.parameters['page'] = {in: 'query', type: 'integer', default: 1}
   #swagger.parameters['size'] = {in: 'query', type: 'integer', default: 10, maximum: 100} */
);
router.post("/employee-wallets/mine/:walletID/transactions", isLoggedIn_1.isLoggedIn, upload_1.upload.none(), controller.createOwnTransaction
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'DEPOSIT/WITHDRAW in the authenticated employee wallet (no target): the available balance goes up / down at once (WITHDRAW also counts as spent; refused when the balance is not enough). TO_BRANCH/FROM_BRANCH (targetBranchId) and TO_CLIENT/FROM_CLIENT (targetClientId) are payouts/receipts: same as POST .../branch-loans and .../client-loans (balance changes, deducted from reports), responding with {entry, wallet}.'
   #swagger.requestBody = {required: true, content: {'application/json': {schema: {$ref: '#/components/schemas/EmployeeWalletTransactionCreateSchema'}}}}
   #swagger.responses[201] = {description: 'Wallet transaction created'} */
);
// The owner cancels a إيداع / سحب entry; the balance is reversed.
router.delete("/employee-wallets/mine/:walletID/transactions/:transactionID", isLoggedIn_1.isLoggedIn, controller.cancelOwnTransaction);
// Personal access is scoped to the authenticated employee in the repository.
router.get("/employee-wallets/mine", isLoggedIn_1.isLoggedIn, controller.getOwnWallets
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Wallets assigned to the authenticated employee.' */
);
router.get("/employee-wallets/mine/:walletID/filters", isLoggedIn_1.isLoggedIn, controller.getOwnWalletFilters
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Destination options from this employee-owned wallet only.' */
);
router.get("/employee-wallets/mine/:walletID/transactions", isLoggedIn_1.isLoggedIn, controller.getOwnTransactions
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'Filtered transactions for a wallet assigned to the authenticated employee.'
   #swagger.parameters['page'] = {in: 'query', type: 'integer', default: 1}
   #swagger.parameters['size'] = {in: 'query', type: 'integer', default: 10, maximum: 100}
   #swagger.parameters['start_date'] = {in: 'query', type: 'string', format: 'date'}
   #swagger.parameters['end_date'] = {in: 'query', type: 'string', format: 'date'}
   #swagger.parameters['target_branch_id'] = {in: 'query', type: 'integer'}
   #swagger.parameters['target_client_id'] = {in: 'query', type: 'integer'}
   #swagger.parameters['type'] = {in: 'query', type: 'string'}
   #swagger.parameters['approved'] = {in: 'query', type: 'boolean'} */
);
router.get("/employee-wallets/mine/:walletID/transactions/pdf", isLoggedIn_1.isLoggedIn, controller.exportOwnTransactionsPDF
/* #swagger.tags = ['Employee Wallets']
   #swagger.description = 'PDF of all matching transactions for an employee-owned wallet.'
   #swagger.responses[200] = {description: 'PDF download', content: {'application/pdf': {schema: {type: 'string', format: 'binary'}}}}
   #swagger.parameters['start_date'] = {in: 'query', type: 'string', format: 'date'}
   #swagger.parameters['end_date'] = {in: 'query', type: 'string', format: 'date'}
   #swagger.parameters['target_branch_id'] = {in: 'query', type: 'integer'}
   #swagger.parameters['target_client_id'] = {in: 'query', type: 'integer'}
   #swagger.parameters['type'] = {in: 'query', type: 'string'}
   #swagger.parameters['approved'] = {in: 'query', type: 'boolean'} */
);
router
    .route("/employee-wallets")
    .get(isLoggedIn_1.isLoggedIn, authorize, controller.getWallets
/* #swagger.tags = ['Employee Wallets'] */
)
    .post(isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.createWallet
/*
#swagger.tags = ['Employee Wallets']
#swagger.requestBody = {required: true, content: {"application/json": {
schema: {$ref: "#/components/schemas/EmployeeWalletCreateSchema"}
}}}
*/
);
// Branch or company manager: top up a wallet from the treasury, or reset it back into the treasury.
router.post("/employee-wallets/:walletID/top-up", isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.topUpWallet);
router.post("/employee-wallets/:walletID/reset", isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.resetWallet);
router.route("/employee-wallets/:walletID/transactions/pdf").get(isLoggedIn_1.isLoggedIn, authorize, controller.exportTransactionsPDF
/*
  #swagger.tags = ['Employee Wallets']
  #swagger.description = 'Download all matching wallet transactions as an Arabic PDF.'
  #swagger.responses[200] = {description: 'PDF download', content: {'application/pdf': {schema: {type: 'string', format: 'binary'}}}}
  #swagger.parameters['start_date'] = {in: 'query', type: 'string', format: 'date', description: 'Inclusive start date in Baghdad time'}
  #swagger.parameters['end_date'] = {in: 'query', type: 'string', format: 'date', description: 'Inclusive end date in Baghdad time'}
  #swagger.parameters['target_branch_id'] = {in: 'query', type: 'integer'}
  #swagger.parameters['target_client_id'] = {in: 'query', type: 'integer'}
  #swagger.parameters['type'] = {in: 'query', type: 'string'}
  #swagger.parameters['approved'] = {in: 'query', type: 'boolean'}
*/
);
router.route("/employee-wallets/:walletID/transactions").get(isLoggedIn_1.isLoggedIn, authorize, controller.getTransactions
/*
  #swagger.tags = ['Employee Wallets']
  #swagger.parameters['page'] = {in: 'query', type: 'integer', default: 1}
  #swagger.parameters['size'] = {in: 'query', type: 'integer', default: 10, maximum: 100}
  #swagger.parameters['start_date'] = {in: 'query', type: 'string', format: 'date', description: 'Inclusive start date in Baghdad time'}
  #swagger.parameters['end_date'] = {in: 'query', type: 'string', format: 'date', description: 'Inclusive end date in Baghdad time'}
  #swagger.parameters['target_branch_id'] = {in: 'query', type: 'integer'}
  #swagger.parameters['target_client_id'] = {in: 'query', type: 'integer'}
  #swagger.parameters['type'] = {in: 'query', type: 'string'}
  #swagger.parameters['approved'] = {in: 'query', type: 'boolean'}
*/
);
router
    .route("/employee-wallets/:walletID")
    .get(isLoggedIn_1.isLoggedIn, authorize, controller.getWallet
/* #swagger.tags = ['Employee Wallets'] */
)
    .patch(isLoggedIn_1.isLoggedIn, authorize, upload_1.upload.none(), controller.updateWallet
/*
#swagger.tags = ['Employee Wallets']
#swagger.requestBody = {required: true, content: {"application/json": {
schema: {$ref: "#/components/schemas/EmployeeWalletUpdateSchema"}
}}}
*/
)
    .delete(isLoggedIn_1.isLoggedIn, authorize, controller.deleteWallet
/* #swagger.tags = ['Employee Wallets'] */
);
exports.default = router;
//# sourceMappingURL=employeeWallets.routes.js.map