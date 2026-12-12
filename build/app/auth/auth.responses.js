"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.userReform = exports.userSelect = void 0;
exports.userSelect = {
    id: true,
    password: true,
    sessionVersion: true,
    username: true,
    name: true,
    admin: {
        select: {
            role: true,
        },
    },
    employee: {
        select: {
            role: true,
            permissions: true,
            orderStatus: true,
            branchId: true,
            clientId: true,
            showTreatury: true,
            company: {
                select: {
                    id: true,
                    name: true,
                    logo: true,
                    mainCompany: true,
                    apiOnly: true,
                },
            },
            branch: {
                select: {
                    parentBranchId: true,
                    repositories: {
                        select: {
                            mainRepository: true,
                        },
                    },
                },
            },
            repository: {
                select: {
                    id: true,
                    mainRepository: true,
                    name: true,
                    type: true,
                },
            },
        },
    },
    client: {
        select: {
            role: true,
            branchId: true,
            company: {
                select: {
                    id: true,
                    name: true,
                    logo: true,
                    mainCompany: true,
                },
            },
        },
    },
};
const userReform = (user) => {
    if (!user) {
        return null;
    }
    return {
        id: user.id,
        username: user.username,
        password: user.password,
        sessionVersion: user.sessionVersion,
        name: user.name,
        clientId: user.employee?.clientId,
        companyID: user.employee?.company.id || user.client?.company.id || null,
        companyName: user.employee?.company.name || user.client?.company.name || null,
        mainCompany: user.employee?.company.mainCompany ??
            user.client?.company.mainCompany ??
            null,
        // Accounts of an API-only partner company see the integration docs, not the dashboard.
        apiOnly: user.employee?.company.apiOnly === true,
        branchId: user.employee?.branchId ??
            user.employee?.branchId ??
            user.client?.branchId,
        parentBranchId: user.employee?.branch?.parentBranchId,
        repositoryId: user.employee?.repository?.id ?? user.employee?.repository?.id ?? null,
        mainRepository: user.employee?.branch?.repositories[0]?.mainRepository || false,
        repository: user.employee?.repository?.name,
        showTreatury: user.employee?.showTreatury,
        type: user.employee?.repository?.type,
        role: (user.admin?.role || user.employee?.role || user.client?.role),
        permissions: user.employee?.permissions || [],
        orderStatus: user.employee?.orderStatus || [],
    };
};
exports.userReform = userReform;
//# sourceMappingURL=auth.responses.js.map