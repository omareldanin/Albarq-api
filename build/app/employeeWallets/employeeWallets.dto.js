"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CompanyParamsSchema = exports.CompanyLoanParamsSchema = exports.CompanyLoansTreasuryListSchema = exports.WalletCompanyParamsSchema = exports.WalletCompanyLoanParamsSchema = exports.WalletCompanyLoansExportSchema = exports.WalletCompanyLoansListSchema = exports.WalletCompanyLoanCreateSchema = exports.BranchLoanParamsSchema = exports.BranchLoansTreasuryListSchema = exports.WalletBranchParamsSchema = exports.WalletBranchLoanParamsSchema = exports.WalletBranchLoansExportSchema = exports.WalletBranchLoansListSchema = exports.WalletBranchLoanCreateSchema = exports.WalletClientSearchSchema = exports.WalletClientParamsSchema = exports.WalletClientLoanParamsSchema = exports.WalletClientLoansExportSchema = exports.WalletClientLoansListSchema = exports.WalletClientLoanCreateSchema = exports.WalletReportSettleSchema = exports.ReportBalancePreviewSchema = exports.MyReportBalancesSchema = exports.ReportBalancesListSchema = exports.WalletReportParamsSchema = exports.WalletReportsExportSchema = exports.WalletReportsListSchema = exports.EmployeeWalletResetSchema = exports.EmployeeWalletTopUpSchema = exports.EmployeeWalletTransactionCreateOpenAPISchema = exports.EmployeeWalletTransactionCreateSchema = exports.EmployeeWalletTargetsSchema = exports.EmployeeWalletUpdateOpenAPISchema = exports.EmployeeWalletCreateOpenAPISchema = exports.EmployeeWalletTransactionsExportSchema = exports.EmployeeWalletTransactionsSchema = exports.EmployeeWalletListSchema = exports.EmployeeWalletParamsSchema = exports.EmployeeWalletUpdateSchema = exports.EmployeeWalletCreateSchema = void 0;
const zod_openapi_1 = require("@anatine/zod-openapi");
const client_1 = require("@prisma/client");
const zod_1 = require("zod");
// Accept JSON numbers and multipart/query strings without coercing null or booleans.
const numericInput = zod_1.z.union([zod_1.z.number(), zod_1.z.string().trim().min(1)]);
const idSchema = numericInput.pipe(zod_1.z.coerce.number().int().positive().max(2147483647));
const walletFields = zod_1.z
    .object({
    employeeID: idSchema.nullable().optional()
})
    .strict();
exports.EmployeeWalletCreateSchema = walletFields;
exports.EmployeeWalletUpdateSchema = walletFields.refine((data) => Object.values(data).some((value) => value !== undefined), { message: "يجب تحديد حقل واحد على الأقل للتعديل" });
exports.EmployeeWalletParamsSchema = zod_1.z.object({ walletID: idSchema });
const paginationSchema = zod_1.z.object({
    page: idSchema.default(1),
    size: numericInput.pipe(zod_1.z.coerce.number().int().min(1).max(100)).default(10)
});
exports.EmployeeWalletListSchema = paginationSchema
    .extend({
    branch_id: idSchema.optional(),
    employee_id: idSchema.optional()
})
    .strict();
const transactionQuerySchema = paginationSchema
    .extend({
    start_date: zod_1.z.string().date().optional(),
    end_date: zod_1.z.string().date().optional(),
    target_branch_id: idSchema.optional(),
    target_client_id: idSchema.optional(),
    type: zod_1.z.nativeEnum(client_1.TransactionType).optional(),
    approved: zod_1.z
        .enum(["true", "false"])
        .transform((value) => value === "true")
        .optional()
})
    .strict();
const validDateRange = ({ start_date, end_date }) => !start_date || !end_date || start_date <= end_date;
const dateRangeError = { message: "تاريخ النهاية يجب أن يكون بعد تاريخ البداية", path: ["end_date"] };
exports.EmployeeWalletTransactionsSchema = transactionQuerySchema.refine(validDateRange, dateRangeError);
exports.EmployeeWalletTransactionsExportSchema = transactionQuerySchema
    .omit({ page: true, size: true })
    .refine(validDateRange, dateRangeError);
function generateWalletSchema(schema) {
    const generated = (0, zod_openapi_1.generateSchema)(schema, true, "3.0");
    // This converter emits a null type for nullable fields; OpenAPI 3.0 uses nullable instead.
    return {
        ...generated,
        properties: {
            ...generated.properties,
            employeeID: { ...(0, zod_openapi_1.generateSchema)(idSchema, true, "3.0"), nullable: true }
        }
    };
}
exports.EmployeeWalletCreateOpenAPISchema = generateWalletSchema(exports.EmployeeWalletCreateSchema);
exports.EmployeeWalletUpdateOpenAPISchema = {
    ...generateWalletSchema(exports.EmployeeWalletUpdateSchema),
    minProperties: 1
};
exports.EmployeeWalletTargetsSchema = paginationSchema
    .extend({
    kind: zod_1.z.enum(["branch", "client"]),
    search: zod_1.z.string().trim().max(100).optional()
})
    .strict();
exports.EmployeeWalletTransactionCreateSchema = zod_1.z
    .object({
    type: zod_1.z.enum(["DEPOSIT", "WITHDRAW", "FROM_BRANCH", "TO_BRANCH", "FROM_CLIENT", "TO_CLIENT"]),
    for: zod_1.z.string().trim().min(1).max(2000),
    paidAmount: numericInput.pipe(zod_1.z.coerce.number().finite().positive().max(Number.MAX_SAFE_INTEGER)),
    targetBranchId: idSchema.optional(),
    targetClientId: idSchema.optional()
})
    .strict()
    .superRefine((data, context) => {
    const branch = data.type === "FROM_BRANCH" || data.type === "TO_BRANCH";
    const client = data.type === "FROM_CLIENT" || data.type === "TO_CLIENT";
    if (branch && !data.targetBranchId)
        context.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ["targetBranchId"],
            message: "يجب تحديد الفرع المستهدف"
        });
    if (client && !data.targetClientId)
        context.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ["targetClientId"],
            message: "يجب تحديد العميل المستهدف"
        });
    if (!branch && data.targetBranchId !== undefined)
        context.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ["targetBranchId"],
            message: "الفرع المستهدف غير مطلوب لهذا النوع"
        });
    if (!client && data.targetClientId !== undefined)
        context.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ["targetClientId"],
            message: "العميل المستهدف غير مطلوب لهذا النوع"
        });
});
exports.EmployeeWalletTransactionCreateOpenAPISchema = (0, zod_openapi_1.generateSchema)(exports.EmployeeWalletTransactionCreateSchema, true, "3.0");
// ---- Top up / reset by the branch or company manager ----
const noteSchema = zod_1.z.string().trim().max(500).optional();
exports.EmployeeWalletTopUpSchema = zod_1.z
    .object({
    amount: numericInput.pipe(zod_1.z.coerce.number().finite().positive().max(Number.MAX_SAFE_INTEGER)),
    note: noteSchema
})
    .strict();
exports.EmployeeWalletResetSchema = zod_1.z.object({ note: noteSchema }).strict();
// ---- Reports transferred to a wallet ----
exports.WalletReportsListSchema = paginationSchema
    .extend({ status: zod_1.z.enum(["pending", "settled", "all"]).default("pending") })
    .strict();
exports.WalletReportsExportSchema = exports.WalletReportsListSchema.omit({ page: true, size: true });
exports.WalletReportParamsSchema = zod_1.z.object({ walletID: idSchema, transactionID: idSchema });
// ---- Balances carried between reports (رصيد مرحّل) ----
const carryType = zod_1.z.enum(["CLIENT", "BRANCH", "COMPANY", "DELIVERY_AGENT", "EMPLOYEE"]);
exports.ReportBalancesListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("open"),
    type: carryType.optional(),
    /** Company manager of the main branch: the branch whose clients / agents to show. */
    targetBranch: zod_1.z.coerce.number().int().positive().optional()
})
    .strict();
/** The user's own balances (agent) or his branch's (branch manager), newest first. */
exports.MyReportBalancesSchema = paginationSchema.strict();
/** The party of the report about to be made; its open balance is added to that report. */
exports.ReportBalancePreviewSchema = zod_1.z
    .object({
    type: carryType,
    client_id: idSchema.optional(),
    store_id: idSchema.optional(),
    branch_id: idSchema.optional(),
    order_type: zod_1.z.enum(["forwarded", "received"]).optional(),
    for_childs: zod_1.z.enum(["true", "false"]).optional(),
    company_id: idSchema.optional(),
    delivery_agent_id: idSchema.optional(),
    employee_id: idSchema.optional()
})
    .strict();
/** What was actually paid out / received; the report's due when not given. */
exports.WalletReportSettleSchema = zod_1.z
    .object({
    amount: numericInput
        .pipe(zod_1.z.coerce.number().finite().min(0, "المبلغ لا يمكن أن يكون سالباً").max(10_000_000_000))
        .optional()
})
    .strict();
// ---- Client loans / amounts received through a wallet (owner only) ----
const clientLoanKind = zod_1.z.enum(["LOAN", "CREDIT"]);
exports.WalletClientLoanCreateSchema = zod_1.z
    .object({
    /** LOAN = صرف سلفة للعميل, CREDIT = استلام مبلغ من العميل. */
    kind: clientLoanKind,
    clientID: idSchema,
    amount: numericInput.pipe(zod_1.z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)),
    note: zod_1.z.string().trim().max(300).optional()
})
    .strict();
exports.WalletClientLoansListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("all"),
    kind: clientLoanKind.optional()
})
    .strict();
exports.WalletClientLoansExportSchema = exports.WalletClientLoansListSchema.omit({ page: true, size: true });
exports.WalletClientLoanParamsSchema = zod_1.z.object({ walletID: idSchema, loanID: idSchema });
exports.WalletClientParamsSchema = zod_1.z.object({ walletID: idSchema, clientID: idSchema });
exports.WalletClientSearchSchema = paginationSchema
    .extend({ search: zod_1.z.string().trim().max(100).optional() })
    .strict();
// ---- Payouts to / receipts from a branch through a wallet (owner only) ----
const branchLoanKind = zod_1.z.enum(["TO_BRANCH", "FROM_BRANCH"]);
exports.WalletBranchLoanCreateSchema = zod_1.z
    .object({
    /** TO_BRANCH = صرف إلى فرع, FROM_BRANCH = استلام من فرع. */
    kind: branchLoanKind,
    branchID: idSchema,
    amount: numericInput.pipe(zod_1.z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)),
    note: zod_1.z.string().trim().max(300).optional()
})
    .strict();
exports.WalletBranchLoansListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("all"),
    kind: branchLoanKind.optional()
})
    .strict();
exports.WalletBranchLoansExportSchema = exports.WalletBranchLoansListSchema.omit({ page: true, size: true });
exports.WalletBranchLoanParamsSchema = zod_1.z.object({ walletID: idSchema, entryID: idSchema });
exports.WalletBranchParamsSchema = zod_1.z.object({ walletID: idSchema, branchID: idSchema });
// ---- Treasury page: all branch payouts / receipts (managers) ----
exports.BranchLoansTreasuryListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("all"),
    kind: branchLoanKind.optional(),
    branch_id: idSchema.optional()
})
    .strict();
exports.BranchLoanParamsSchema = zod_1.z.object({ entryID: idSchema });
// ---- Payouts to (سلفة) / receipts from (استلام) a partner company: wallets and treasury ----
const companyLoanKind = zod_1.z.enum(["TO_COMPANY", "FROM_COMPANY"]);
exports.WalletCompanyLoanCreateSchema = zod_1.z
    .object({
    /** TO_COMPANY = سلفة للشركة, FROM_COMPANY = استلام من الشركة. */
    kind: companyLoanKind,
    companyID: idSchema,
    amount: numericInput.pipe(zod_1.z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)),
    note: zod_1.z.string().trim().max(300).optional()
})
    .strict();
exports.WalletCompanyLoansListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("all"),
    kind: companyLoanKind.optional()
})
    .strict();
exports.WalletCompanyLoansExportSchema = exports.WalletCompanyLoansListSchema.omit({ page: true, size: true });
exports.WalletCompanyLoanParamsSchema = zod_1.z.object({ walletID: idSchema, entryID: idSchema });
exports.WalletCompanyParamsSchema = zod_1.z.object({ walletID: idSchema, companyID: idSchema });
exports.CompanyLoansTreasuryListSchema = paginationSchema
    .extend({
    status: zod_1.z.enum(["open", "settled", "all"]).default("all"),
    kind: companyLoanKind.optional(),
    company_id: idSchema.optional()
})
    .strict();
exports.CompanyLoanParamsSchema = zod_1.z.object({ entryID: idSchema });
exports.CompanyParamsSchema = zod_1.z.object({ companyID: idSchema });
//# sourceMappingURL=employeeWallets.dto.js.map