import { generateSchema } from "@anatine/zod-openapi";
import { TransactionType } from "@prisma/client";
import { z } from "zod";

// Accept JSON numbers and multipart/query strings without coercing null or booleans.
const numericInput = z.union([z.number(), z.string().trim().min(1)]);
const idSchema = numericInput.pipe(z.coerce.number().int().positive().max(2147483647));

const walletFields = z
    .object({
        employeeID: idSchema.nullable().optional()
    })
    .strict();

export const EmployeeWalletCreateSchema = walletFields;

export const EmployeeWalletUpdateSchema = walletFields.refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    { message: "يجب تحديد حقل واحد على الأقل للتعديل" }
);

export const EmployeeWalletParamsSchema = z.object({ walletID: idSchema });

const paginationSchema = z.object({
    page: idSchema.default(1),
    size: numericInput.pipe(z.coerce.number().int().min(1).max(100)).default(10)
});

export const EmployeeWalletListSchema = paginationSchema
    .extend({
        branch_id: idSchema.optional(),
        employee_id: idSchema.optional()
    })
    .strict();

const transactionQuerySchema = paginationSchema
    .extend({
        start_date: z.string().date().optional(),
        end_date: z.string().date().optional(),
        target_branch_id: idSchema.optional(),
        target_client_id: idSchema.optional(),
        type: z.nativeEnum(TransactionType).optional(),
        approved: z
            .enum(["true", "false"])
            .transform((value) => value === "true")
            .optional()
    })
    .strict();

const validDateRange = ({ start_date, end_date }: { start_date?: string; end_date?: string }) =>
    !start_date || !end_date || start_date <= end_date;
const dateRangeError = { message: "تاريخ النهاية يجب أن يكون بعد تاريخ البداية", path: ["end_date"] };

export const EmployeeWalletTransactionsSchema = transactionQuerySchema.refine(validDateRange, dateRangeError);
export const EmployeeWalletTransactionsExportSchema = transactionQuerySchema
    .omit({ page: true, size: true })
    .refine(validDateRange, dateRangeError);
export type EmployeeWalletTransactionsExportType = z.infer<typeof EmployeeWalletTransactionsExportSchema>;

export type EmployeeWalletCreateType = z.infer<typeof EmployeeWalletCreateSchema>;
export type EmployeeWalletUpdateType = z.infer<typeof EmployeeWalletUpdateSchema>;
export type EmployeeWalletListType = z.infer<typeof EmployeeWalletListSchema>;
export type EmployeeWalletTransactionsType = z.infer<typeof EmployeeWalletTransactionsSchema>;

function generateWalletSchema(schema: z.ZodTypeAny) {
    const generated = generateSchema(schema, true, "3.0");
    // This converter emits a null type for nullable fields; OpenAPI 3.0 uses nullable instead.
    return {
        ...generated,
        properties: {
            ...generated.properties,
            employeeID: { ...generateSchema(idSchema, true, "3.0"), nullable: true }
        }
    };
}

export const EmployeeWalletCreateOpenAPISchema = generateWalletSchema(EmployeeWalletCreateSchema);
export const EmployeeWalletUpdateOpenAPISchema = {
    ...generateWalletSchema(EmployeeWalletUpdateSchema),
    minProperties: 1
};

export const EmployeeWalletTargetsSchema = paginationSchema
    .extend({
        kind: z.enum(["branch", "client"]),
        search: z.string().trim().max(100).optional()
    })
    .strict();
export type EmployeeWalletTargetsType = z.infer<typeof EmployeeWalletTargetsSchema>;

export const EmployeeWalletTransactionCreateSchema = z
    .object({
        type: z.enum(["DEPOSIT", "WITHDRAW", "FROM_BRANCH", "TO_BRANCH", "FROM_CLIENT", "TO_CLIENT"]),
        for: z.string().trim().min(1).max(2000),
        paidAmount: numericInput.pipe(z.coerce.number().finite().positive().max(Number.MAX_SAFE_INTEGER)),
        targetBranchId: idSchema.optional(),
        targetClientId: idSchema.optional()
    })
    .strict()
    .superRefine((data, context) => {
        const branch = data.type === "FROM_BRANCH" || data.type === "TO_BRANCH";
        const client = data.type === "FROM_CLIENT" || data.type === "TO_CLIENT";
        if (branch && !data.targetBranchId)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["targetBranchId"],
                message: "يجب تحديد الفرع المستهدف"
            });
        if (client && !data.targetClientId)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["targetClientId"],
                message: "يجب تحديد العميل المستهدف"
            });
        if (!branch && data.targetBranchId !== undefined)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["targetBranchId"],
                message: "الفرع المستهدف غير مطلوب لهذا النوع"
            });
        if (!client && data.targetClientId !== undefined)
            context.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["targetClientId"],
                message: "العميل المستهدف غير مطلوب لهذا النوع"
            });
    });
export type EmployeeWalletTransactionCreateType = z.infer<typeof EmployeeWalletTransactionCreateSchema>;
export const EmployeeWalletTransactionCreateOpenAPISchema = generateSchema(
    EmployeeWalletTransactionCreateSchema,
    true,
    "3.0"
);

// ---- Top up / reset by the branch or company manager ----
const noteSchema = z.string().trim().max(500).optional();

export const EmployeeWalletTopUpSchema = z
    .object({
        amount: numericInput.pipe(z.coerce.number().finite().positive().max(Number.MAX_SAFE_INTEGER)),
        note: noteSchema
    })
    .strict();
export type EmployeeWalletTopUpType = z.infer<typeof EmployeeWalletTopUpSchema>;

export const EmployeeWalletResetSchema = z.object({ note: noteSchema }).strict();
export type EmployeeWalletResetType = z.infer<typeof EmployeeWalletResetSchema>;

// ---- Reports transferred to a wallet ----
export const WalletReportsListSchema = paginationSchema
    .extend({ status: z.enum(["pending", "settled", "all"]).default("pending") })
    .strict();
export type WalletReportsListType = z.infer<typeof WalletReportsListSchema>;
export const WalletReportsExportSchema = WalletReportsListSchema.omit({ page: true, size: true });

export const WalletReportParamsSchema = z.object({ walletID: idSchema, transactionID: idSchema });
// ---- Balances carried between reports (رصيد مرحّل) ----
const carryType = z.enum(["CLIENT", "BRANCH", "COMPANY", "DELIVERY_AGENT", "EMPLOYEE"]);

export const ReportBalancesListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("open"),
        type: carryType.optional(),
        /** Company manager of the main branch: the branch whose clients / agents to show. */
        targetBranch: z.coerce.number().int().positive().optional()
    })
    .strict();

/** The user's own balances (agent) or his branch's (branch manager), newest first. */
export const MyReportBalancesSchema = paginationSchema.strict();

/** The party of the report about to be made; its open balance is added to that report. */
export const ReportBalancePreviewSchema = z
    .object({
        type: carryType,
        client_id: idSchema.optional(),
        store_id: idSchema.optional(),
        branch_id: idSchema.optional(),
        order_type: z.enum(["forwarded", "received"]).optional(),
        for_childs: z.enum(["true", "false"]).optional(),
        company_id: idSchema.optional(),
        delivery_agent_id: idSchema.optional(),
        employee_id: idSchema.optional()
    })
    .strict();

/** What was actually paid out / received; the report's due when not given. */
export const WalletReportSettleSchema = z
    .object({
        amount: numericInput
            .pipe(z.coerce.number().finite().min(0, "المبلغ لا يمكن أن يكون سالباً").max(10_000_000_000))
            .optional()
    })
    .strict();

// ---- Client loans / amounts received through a wallet (owner only) ----
const clientLoanKind = z.enum(["LOAN", "CREDIT"]);

export const WalletClientLoanCreateSchema = z
    .object({
        /** LOAN = صرف سلفة للعميل, CREDIT = استلام مبلغ من العميل. */
        kind: clientLoanKind,
        clientID: idSchema,
        amount: numericInput.pipe(
            z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)
        ),
        note: z.string().trim().max(300).optional()
    })
    .strict();
export type WalletClientLoanCreateType = z.infer<typeof WalletClientLoanCreateSchema>;

export const WalletClientLoansListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("all"),
        kind: clientLoanKind.optional()
    })
    .strict();
export type WalletClientLoansListType = z.infer<typeof WalletClientLoansListSchema>;
export const WalletClientLoansExportSchema = WalletClientLoansListSchema.omit({ page: true, size: true });

export const WalletClientLoanParamsSchema = z.object({ walletID: idSchema, loanID: idSchema });
export const WalletClientParamsSchema = z.object({ walletID: idSchema, clientID: idSchema });

export const WalletClientSearchSchema = paginationSchema
    .extend({ search: z.string().trim().max(100).optional() })
    .strict();
export type WalletClientSearchType = z.infer<typeof WalletClientSearchSchema>;

// ---- Payouts to / receipts from a branch through a wallet (owner only) ----
const branchLoanKind = z.enum(["TO_BRANCH", "FROM_BRANCH"]);

export const WalletBranchLoanCreateSchema = z
    .object({
        /** TO_BRANCH = صرف إلى فرع, FROM_BRANCH = استلام من فرع. */
        kind: branchLoanKind,
        branchID: idSchema,
        amount: numericInput.pipe(
            z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)
        ),
        note: z.string().trim().max(300).optional()
    })
    .strict();
export type WalletBranchLoanCreateType = z.infer<typeof WalletBranchLoanCreateSchema>;

export const WalletBranchLoansListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("all"),
        kind: branchLoanKind.optional()
    })
    .strict();
export type WalletBranchLoansListType = z.infer<typeof WalletBranchLoansListSchema>;
export const WalletBranchLoansExportSchema = WalletBranchLoansListSchema.omit({ page: true, size: true });

export const WalletBranchLoanParamsSchema = z.object({ walletID: idSchema, entryID: idSchema });
export const WalletBranchParamsSchema = z.object({ walletID: idSchema, branchID: idSchema });

// ---- Treasury page: all branch payouts / receipts (managers) ----
export const BranchLoansTreasuryListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("all"),
        kind: branchLoanKind.optional(),
        branch_id: idSchema.optional()
    })
    .strict();
export type BranchLoansTreasuryListType = z.infer<typeof BranchLoansTreasuryListSchema>;
export const BranchLoanParamsSchema = z.object({ entryID: idSchema });

// ---- Payouts to (سلفة) / receipts from (استلام) a partner company: wallets and treasury ----
const companyLoanKind = z.enum(["TO_COMPANY", "FROM_COMPANY"]);

export const WalletCompanyLoanCreateSchema = z
    .object({
        /** TO_COMPANY = سلفة للشركة, FROM_COMPANY = استلام من الشركة. */
        kind: companyLoanKind,
        companyID: idSchema,
        amount: numericInput.pipe(
            z.coerce.number().finite().positive("المبلغ يجب أن يكون أكبر من صفر").max(1_000_000_000)
        ),
        note: z.string().trim().max(300).optional()
    })
    .strict();
export type WalletCompanyLoanCreateType = z.infer<typeof WalletCompanyLoanCreateSchema>;

export const WalletCompanyLoansListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("all"),
        kind: companyLoanKind.optional()
    })
    .strict();
export type WalletCompanyLoansListType = z.infer<typeof WalletCompanyLoansListSchema>;
export const WalletCompanyLoansExportSchema = WalletCompanyLoansListSchema.omit({ page: true, size: true });

export const WalletCompanyLoanParamsSchema = z.object({ walletID: idSchema, entryID: idSchema });
export const WalletCompanyParamsSchema = z.object({ walletID: idSchema, companyID: idSchema });

export const CompanyLoansTreasuryListSchema = paginationSchema
    .extend({
        status: z.enum(["open", "settled", "all"]).default("all"),
        kind: companyLoanKind.optional(),
        company_id: idSchema.optional()
    })
    .strict();
export type CompanyLoansTreasuryListType = z.infer<typeof CompanyLoansTreasuryListSchema>;
export const CompanyLoanParamsSchema = z.object({ entryID: idSchema });
export const CompanyParamsSchema = z.object({ companyID: idSchema });
