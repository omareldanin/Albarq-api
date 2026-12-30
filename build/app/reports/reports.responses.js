"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AllreportReform = exports.reportReform = exports.AllreportSelect = exports.reportSelect = exports.reportDeliveryReform = exports.reportDeliverySelect = void 0;
const reportAgentSelect = {
    receivingAgentId: true,
    agent: { select: { user: { select: { id: true, name: true } } } },
};
exports.reportDeliverySelect = {
    id: true,
    status: true,
    confirmed: true,
    delivered: true,
    deliveredAt: true,
    clientReport: { select: reportAgentSelect },
};
const reportDeliveryReform = (report) => ({
    ...report,
    clientReport: report.clientReport && {
        receivingAgentId: report.clientReport.receivingAgentId,
        agent: report.clientReport.agent?.user ?? null,
    },
});
exports.reportDeliveryReform = reportDeliveryReform;
exports.reportSelect = {
    ...exports.reportDeliverySelect,
    createdBy: {
        select: {
            id: true,
            branchId: true,
            user: {
                select: {
                    id: true,
                    name: true,
                },
            },
        },
    },
    baghdadOrdersCount: true,
    governoratesOrdersCount: true,
    totalCost: true,
    paidAmount: true,
    deliveryCost: true,
    clientNet: true,
    loansDeduction: true,
    clientCredits: true,
    branchDeduction: true,
    companyLoansDeduction: true,
    companyCredits: true,
    deletedBeforeIds: true,
    carriedBalance: true,
    deliveryAgentNet: true,
    branchNet: true,
    companyNet: true,
    type: true,
    url: true,
    createdAt: true,
    updatedAt: true,
    employeeReport: {
        select: {
            id: true,
            employee: {
                select: {
                    branch: {
                        select: {
                            name: true,
                        },
                    },
                    user: {
                        select: {
                            name: true,
                            phone: true,
                        },
                    },
                },
            },
        },
    },
    clientReport: {
        select: {
            ...reportAgentSelect,
            id: true,
            secondaryType: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
            client: {
                select: {
                    branch: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    user: {
                        select: {
                            id: true,
                            name: true,
                            phone: true,
                        },
                    },
                },
            },
            store: {
                select: {
                    id: true,
                    name: true,
                },
            },
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    repositoryReport: {
        select: {
            id: true,
            secondaryType: true,
            targetRepositoryId: true,
            targetRepositoryName: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                },
            },
        },
    },
    branchReport: {
        select: {
            type: true,
            id: true,
            branch: {
                select: {
                    id: true,
                    name: true,
                    // A branch manager may open the reports of his branch's child branches.
                    parentBranchId: true,
                },
            },
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                    branchReportId: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    governorateReport: {
        select: {
            id: true,
            governorate: true,
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                    governorateReportId: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    deliveryAgentReport: {
        select: {
            id: true,
            deliveryAgent: {
                select: {
                    user: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
            },
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                    deliveryAgentReportId: true,
                },
            },
            deliveryAgentDeliveryCost: true,
        },
    },
    companyReport: {
        select: {
            id: true,
            secondaryType: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
            company: {
                select: {
                    id: true,
                    name: true,
                },
            },
            orders: {
                select: {
                    id: true,
                    receiptNumber: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    company: {
        select: {
            id: true,
            name: true,
            logo: true,
        },
    },
    deleted: true,
    deletedAt: true,
    deletedBy: {
        select: {
            id: true,
            name: true,
        },
    },
};
exports.AllreportSelect = {
    ...exports.reportDeliverySelect,
    createdBy: {
        select: {
            id: true,
            branchId: true,
            user: {
                select: {
                    id: true,
                    name: true,
                },
            },
        },
    },
    baghdadOrdersCount: true,
    governoratesOrdersCount: true,
    totalCost: true,
    paidAmount: true,
    deliveryCost: true,
    clientNet: true,
    loansDeduction: true,
    clientCredits: true,
    branchDeduction: true,
    companyLoansDeduction: true,
    companyCredits: true,
    deletedBeforeIds: true,
    carriedBalance: true,
    deliveryAgentNet: true,
    branchNet: true,
    companyNet: true,
    type: true,
    url: true,
    createdAt: true,
    updatedAt: true,
    clientReport: {
        select: {
            ...reportAgentSelect,
            id: true,
            secondaryType: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
            client: {
                select: {
                    branch: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    user: {
                        select: {
                            id: true,
                            name: true,
                            phone: true,
                        },
                    },
                },
            },
            store: {
                select: {
                    id: true,
                    name: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    repositoryReport: {
        select: {
            id: true,
            secondaryType: true,
            targetRepositoryId: true,
            targetRepositoryName: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
        },
    },
    employeeReport: {
        select: {
            id: true,
            employee: {
                select: {
                    branch: {
                        select: {
                            name: true,
                        },
                    },
                    user: {
                        select: {
                            name: true,
                            phone: true,
                        },
                    },
                },
            },
        },
    },
    branchReport: {
        select: {
            type: true,
            id: true,
            branch: {
                select: {
                    id: true,
                    name: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    governorateReport: {
        select: {
            id: true,
            governorate: true,
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    deliveryAgentReport: {
        select: {
            id: true,
            deliveryAgent: {
                select: {
                    user: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
            },
            deliveryAgentDeliveryCost: true,
        },
    },
    companyReport: {
        select: {
            id: true,
            secondaryType: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                },
            },
            company: {
                select: {
                    id: true,
                    name: true,
                },
            },
            baghdadDeliveryCost: true,
            governoratesDeliveryCost: true,
        },
    },
    company: {
        select: {
            id: true,
            name: true,
            logo: true,
        },
    },
    deleted: true,
    deletedAt: true,
    deletedBy: {
        select: {
            id: true,
            name: true,
        },
    },
};
const reportReform = (report) => {
    if (!report) {
        return null;
    }
    const reportData = {
        ...report,
        // Loans deducted, amounts received from the client added back, and what was left from its
        // earlier reports (carriedBalance, added to every type's due).
        clientDue: report.clientNet -
            report.loansDeduction +
            report.clientCredits +
            report.carriedBalance,
        // The report PDF shows the deduction/addition rows only when there are any.
        hasDueAdjustments: report.loansDeduction > 0 ||
            report.clientCredits > 0 ||
            report.carriedBalance !== 0,
        // Branch reports: wallet receipts (صادر) or payouts (وارد) made before the report.
        branchDue: report.branchNet - report.branchDeduction + report.carriedBalance,
        hasBranchAdjustments: report.branchDeduction > 0 || report.carriedBalance !== 0,
        // Delivery-agent reports: what the agent hands over; employee reports: what is paid.
        agentDue: report.companyNet + report.carriedBalance,
        employeeDue: report.deliveryAgentNet + report.carriedBalance,
        // «+ 10,000» left unpaid / unreceived, «- 5,000» paid / received over.
        carriedBalanceText: `${report.carriedBalance > 0 ? "+" : "-"} ${Math.abs(report.carriedBalance).toLocaleString("en-US")}`,
        branchDeductionLabel: report.branchReport?.type === "received"
            ? "مبالغ مستلمة من الفرع مسبقاً"
            : "مبالغ مصروفة للفرع مسبقاً",
        // Delivered company reports: our payouts to the partner deducted, its receipts added.
        companyDue: report.companyNet -
            report.companyLoansDeduction +
            report.companyCredits +
            report.carriedBalance,
        hasCompanyAdjustments: report.companyLoansDeduction > 0 ||
            report.companyCredits > 0 ||
            report.carriedBalance !== 0,
        createdBy: report.createdBy.user,
        insideOrdersCount: 0,
        total: 0,
        baghdadTotal: 0,
        insideTotal: 0,
        otherTotal: 0,
        createdByBrachId: report.createdBy.branchId,
        secondaryType: report.type === "CLIENT"
            ? report.clientReport?.secondaryType
            : report.type === "COMPANY"
                ? report.companyReport?.secondaryType
                : report.type === "REPOSITORY"
                    ? report.repositoryReport?.secondaryType
                    : "DELIVERED",
        clientReport: report.clientReport && {
            reportNumber: report.clientReport.id,
            receivingAgentId: report.clientReport.receivingAgentId,
            agent: report.clientReport.agent?.user ?? null,
            clientReportOrders: report.clientReport.orders ?? [],
            client: report.clientReport.client.user,
            store: report.clientReport.store,
            branch: report.clientReport.client.branch,
            baghdadDeliveryCost: report.clientReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.clientReport.governoratesDeliveryCost,
            secondaryType: report.clientReport.secondaryType,
        },
        repositoryReport: report.repositoryReport && {
            reportNumber: report.repositoryReport.id,
            repositoryReportOrders: report.repositoryReport.orders ?? [],
            repository: report.repositoryReport.repository,
            secondaryType: report.repositoryReport.secondaryType,
            targetRepositoryId: report.repositoryReport.targetRepositoryId,
            targetRepositoryName: report.repositoryReport.targetRepositoryName,
        },
        branchReport: report.branchReport && {
            reportNumber: report.branchReport.id,
            branchReportOrders: report.branchReport.orders ?? [],
            branch: report.branchReport.branch,
            baghdadDeliveryCost: report.branchReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.branchReport.governoratesDeliveryCost,
            type: report.branchReport.type,
        },
        governorateReport: report.governorateReport && {
            reportNumber: report.governorateReport.id,
            governorateReportOrders: report.governorateReport.orders ?? [],
            governorate: report.governorateReport.governorate,
            baghdadDeliveryCost: report.governorateReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.governorateReport.governoratesDeliveryCost,
        },
        deliveryAgentReport: report.deliveryAgentReport && {
            reportNumber: report.deliveryAgentReport.id,
            deliveryAgentReportOrders: report.deliveryAgentReport.orders ?? [],
            deliveryAgent: report.deliveryAgentReport.deliveryAgent.user,
            deliveryAgentDeliveryCost: report.deliveryAgentReport.deliveryAgentDeliveryCost,
        },
        employeeReport: report.employeeReport && {
            reportNumber: report.employeeReport.id,
            employee: report.employeeReport.employee?.user.name,
            phone: report.employeeReport.employee?.user.phone,
            branch: report.employeeReport.employee?.branch?.name,
        },
        companyReport: report.companyReport && {
            reportNumber: report.companyReport.id,
            companyReportOrders: report.companyReport.orders ?? [],
            company: report.companyReport.company,
            baghdadDeliveryCost: report.companyReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.companyReport.governoratesDeliveryCost,
            secondaryType: report.companyReport.secondaryType,
        },
        company: report.company,
        deleted: report.deleted,
        deletedBy: report.deleted && report.deletedBy,
        deletedAt: report.deletedAt?.toISOString(),
    };
    return reportData;
};
exports.reportReform = reportReform;
const AllreportReform = (report) => {
    if (!report) {
        return null;
    }
    const reportData = {
        ...report,
        // Loans deducted, amounts received from the client added back, and what was left from its
        // earlier reports (carriedBalance, added to every type's due).
        clientDue: report.clientNet -
            report.loansDeduction +
            report.clientCredits +
            report.carriedBalance,
        // The report PDF shows the deduction/addition rows only when there are any.
        hasDueAdjustments: report.loansDeduction > 0 ||
            report.clientCredits > 0 ||
            report.carriedBalance !== 0,
        // Branch reports: wallet receipts (صادر) or payouts (وارد) made before the report.
        branchDue: report.branchNet - report.branchDeduction + report.carriedBalance,
        hasBranchAdjustments: report.branchDeduction > 0 || report.carriedBalance !== 0,
        // Delivery-agent reports: what the agent hands over; employee reports: what is paid.
        agentDue: report.companyNet + report.carriedBalance,
        employeeDue: report.deliveryAgentNet + report.carriedBalance,
        // «+ 10,000» left unpaid / unreceived, «- 5,000» paid / received over.
        carriedBalanceText: `${report.carriedBalance > 0 ? "+" : "-"} ${Math.abs(report.carriedBalance).toLocaleString("en-US")}`,
        branchDeductionLabel: report.branchReport?.type === "received"
            ? "مبالغ مستلمة من الفرع مسبقاً"
            : "مبالغ مصروفة للفرع مسبقاً",
        // Delivered company reports: our payouts to the partner deducted, its receipts added.
        companyDue: report.companyNet -
            report.companyLoansDeduction +
            report.companyCredits +
            report.carriedBalance,
        hasCompanyAdjustments: report.companyLoansDeduction > 0 ||
            report.companyCredits > 0 ||
            report.carriedBalance !== 0,
        createdBy: report.createdBy.user,
        insideOrdersCount: 0,
        total: 0,
        baghdadTotal: 0,
        insideTotal: 0,
        otherTotal: 0,
        createdByBrachId: report.createdBy.branchId,
        secondaryType: report.type === "CLIENT"
            ? report.clientReport?.secondaryType
            : report.type === "COMPANY"
                ? report.companyReport?.secondaryType
                : report.type === "REPOSITORY"
                    ? report.repositoryReport?.secondaryType
                    : "DELIVERED",
        clientReport: report.clientReport && {
            reportNumber: report.clientReport.id,
            receivingAgentId: report.clientReport.receivingAgentId,
            agent: report.clientReport.agent?.user ?? null,
            client: report.clientReport.client.user,
            store: report.clientReport.store,
            branch: report.clientReport.client.branch,
            baghdadDeliveryCost: report.clientReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.clientReport.governoratesDeliveryCost,
            secondaryType: report.clientReport.secondaryType,
        },
        employeeReport: report.employeeReport && {
            reportNumber: report.employeeReport.id,
            employee: report.employeeReport.employee?.user.name,
            phone: report.employeeReport.employee?.user.phone,
            branch: report.employeeReport.employee?.branch?.name,
        },
        repositoryReport: report.repositoryReport && {
            reportNumber: report.repositoryReport.id,
            repository: report.repositoryReport.repository,
            secondaryType: report.repositoryReport.secondaryType,
            targetRepositoryId: report.repositoryReport.targetRepositoryId,
            targetRepositoryName: report.repositoryReport.targetRepositoryName,
        },
        branchReport: report.branchReport && {
            reportNumber: report.branchReport.id,
            branch: report.branchReport.branch,
            baghdadDeliveryCost: report.branchReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.branchReport.governoratesDeliveryCost,
            type: report.branchReport.type,
        },
        governorateReport: report.governorateReport && {
            reportNumber: report.governorateReport.id,
            governorate: report.governorateReport.governorate,
            baghdadDeliveryCost: report.governorateReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.governorateReport.governoratesDeliveryCost,
        },
        deliveryAgentReport: report.deliveryAgentReport && {
            reportNumber: report.deliveryAgentReport.id,
            deliveryAgent: report.deliveryAgentReport.deliveryAgent.user,
            deliveryAgentDeliveryCost: report.deliveryAgentReport.deliveryAgentDeliveryCost,
        },
        companyReport: report.companyReport && {
            reportNumber: report.companyReport.id,
            company: report.companyReport.company,
            baghdadDeliveryCost: report.companyReport.baghdadDeliveryCost,
            governoratesDeliveryCost: report.companyReport.governoratesDeliveryCost,
            secondaryType: report.companyReport.secondaryType,
        },
        company: report.company,
        deleted: report.deleted,
        deletedBy: report.deleted && report.deletedBy,
        deletedAt: report.deletedAt?.toISOString(),
    };
    return reportData;
};
exports.AllreportReform = AllreportReform;
/* --------------------------------------------------------------- */
//# sourceMappingURL=reports.responses.js.map