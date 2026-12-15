"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isApiClient = void 0;
const AppError_1 = require("../lib/AppError");
const clientApiKeyCache_1 = require("../lib/clientApiKeyCache");
const isApiClient = async (req, res, next) => {
    // Express 4 doesn't catch errors of async middlewares: without this, a database error here
    // became an unhandled rejection and the process shut down (server.ts).
    try {
        const apiKey = req.header("x-api-key");
        const authToken = req.headers.authorization?.replace("Api-Key ", "");
        if (apiKey && authToken && apiKey !== authToken) {
            return next(new AppError_1.AppError("Conflicting credentials", 401));
        }
        const secret = apiKey ?? authToken;
        if (!secret) {
            return res.status(401).json({
                success: false,
                message: "Invalid authentication token",
            });
        }
        const client = await (0, clientApiKeyCache_1.lookupClientApiKey)(secret);
        // Wrong or revoked key: same answer as before (isAutherized refused it with 403).
        if (!client) {
            return next(new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403));
        }
        res.locals.user = {
            id: client.user.id,
            name: client.user.name,
            username: client.user.username,
            role: client.role,
            permissions: [],
            companyID: client.companyId,
            companyName: client.company.name,
            mainCompany: true,
            clientId: client.user.id,
            branchId: client.branchId,
            parentBranchId: 0,
            mainRepository: true,
            showTreatury: false,
            repositoryId: 0,
        };
        // GRANT ACCESS
        next();
    }
    catch (error) {
        next(error);
    }
};
exports.isApiClient = isApiClient;
//# sourceMappingURL=isApiClient.js.map