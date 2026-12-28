import {Router} from "express";
import {EmployeeRole} from "@prisma/client";
import {TransactionsController} from "./transactions.controller";
import {isLoggedIn} from "../../middlewares/isLoggedIn";
import {isAutherized} from "../../middlewares/isAutherized";
import {upload} from "../../middlewares/upload";

const router = Router();
const transactionsController = new TransactionsController();

router
  .route("/transactions")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getAllTransactions,
  )
  .post(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    upload.none(),
    transactionsController.createTransaction,
  );

// --- specific/static paths BEFORE the :transactionID param route ---

router
  .route("/transactions/statistics")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getStatistics,
  );

router
  .route("/transactions/statistics/breakdown")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getStatisticsBreakdown,
    /*
      #swagger.tags = ['Transactions']
      #swagger.description = 'Treasury boxes split per person: type=forClients (مبالغ مستحقة لعملاء, per client) or notReceived (فلوس مع المناديب, per delivery agent). Same orders and amounts as /transactions/statistics.'
      #swagger.parameters['type'] = {in: 'query', required: true, type: 'string', enum: ['forClients', 'notReceived']}
      #swagger.parameters['targetBranch'] = {in: 'query', type: 'integer'}
    */
  );

router
  .route("/transactions/statistics/at-albarq/orders")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getAtAlbarqOrders,
    /*
      #swagger.tags = ['Transactions']
      #swagger.description = 'Orders behind the treasury box المبلغ المستحق عند البرق: our delivered orders forwarded to Al Barq (company 16) with no delivered company report. Same orders and totals as atAlbarq in /transactions/statistics.'
      #swagger.parameters['targetBranch'] = {in: 'query', type: 'integer'}
      #swagger.parameters['page'] = {in: 'query', type: 'integer'}
      #swagger.parameters['size'] = {in: 'query', type: 'integer'}
      #swagger.parameters['search'] = {in: 'query', type: 'string'}
    */
  );

router
  .route("/transactions/daily-statistics")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getDailyStatistics,
  );

router
  .route("/transactions/orders-by-branch")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getOrdersByBranch,
  );

router
  .route("/transactions/profits/daily")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getAllDailyProfits,
  );

router
  .route("/transactions/profits/by-branch")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getStatisticsByBranch,
  );

router
  .route("/transactions/profits/orders")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getProfitOrders,
  );
router
  .route("/transactions/profits")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getBranchrofit,
  );

router
  .route("/transactions/approve-all")
  .patch(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    upload.none(),
    transactionsController.approveAllBranchTransactions,
  );

// --- parameterized routes AFTER ---

router
  .route("/transactions/:transactionID")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    transactionsController.getTransaction,
  )
  .patch(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    upload.none(),
    transactionsController.updateTransaction,
  )
  .delete(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    upload.none(),
    transactionsController.deleteTransaction,
  );

router
  .route("/transactions/:transactionID/approve")
  .patch(
    isLoggedIn,
    isAutherized([EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER]),
    upload.none(),
    transactionsController.approveAllBranchTransactions === undefined
      ? transactionsController.approveTransaction
      : transactionsController.approveTransaction,
  );

export default router;
