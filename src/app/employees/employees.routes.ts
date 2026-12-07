import {Router} from "express";

// import { upload } from "../../middlewares/upload.middleware";
import {AdminRole, ClientRole, EmployeeRole, Permission} from "@prisma/client";
import {isAutherized} from "../../middlewares/isAutherized";
// import { EmployeeRole } from "@prisma/client";
// import { isAutherized } from "../../middlewares/isAutherized.middleware";
import {isLoggedIn} from "../../middlewares/isLoggedIn";
import {upload} from "../../middlewares/upload";
import {EmployeesController} from "./employees.controller";
import {getBranchAgentsClients, setAgentClients} from "./receivingAgentClients";
import {getAgentDailyOrders, setAgentsDailyLimit} from "./agentDailyLimit";

const router = Router();
const employeesController = new EmployeesController();

// Receiving agents manager: link clients of his branch to the receiving agents of his branch.
router
  .route("/employees/receiving-agents/clients")
  .get(
    isLoggedIn,
    isAutherized([EmployeeRole.RECEIVING_AGENTS_MANAGER]),
    getBranchAgentsClients,
  );
router
  .route("/employees/receiving-agents/:agentID/clients")
  .put(
    isLoggedIn,
    isAutherized([EmployeeRole.RECEIVING_AGENTS_MANAGER]),
    setAgentClients,
  );

router.route("/employees").post(
  isLoggedIn,
  isAutherized(
    [
      AdminRole.ADMIN,
      AdminRole.ADMIN_ASSISTANT,
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.CLIENT,
      EmployeeRole.CLIENT_ASSISTANT,
    ],
    [Permission.ADD_DELIVERY_AGENT, Permission.MANAGE_EMPLOYEES],
  ),
  upload.fields([
    {name: "avatar", maxCount: 1},
    {name: "idCard", maxCount: 1},
    {name: "residencyCard", maxCount: 1},
  ]),
  // upload.none(),
  employeesController.createEmployee,
  /*
        #swagger.tags = ['Employees Routes']

        #swagger.requestBody = {
            required: true,
            content: {
                "application/json": {
                    schema: { $ref: "#/components/schemas/EmployeeCreateSchema" },
                    examples: {
                        EmployeeCreateExample: { $ref: "#/components/examples/EmployeeCreateExample" }
                    }
                }
            }
        }
    */
);

router.route("/employees").get(
  isLoggedIn,
  isAutherized([
    EmployeeRole.COMPANY_MANAGER,
    AdminRole.ADMIN,
    AdminRole.ADMIN_ASSISTANT,
    //TODO: Remove later
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  employeesController.getAllEmployees,
  /*
        #swagger.tags = ['Employees Routes']

        #swagger.parameters['page'] = {
            in: 'query',
            description: 'Page Number',
            required: false
        }

        #swagger.parameters['size'] = {
            in: 'query',
            description: 'Page Size (Number of Items per Page) (Default: 10)',
            required: false
        }

        #swagger.parameters['roles'] = {
            in: 'query',
            description: 'Employee EmployeeRoles (Comma Separated)',
            required: false
        }
    */
);

// Delivery agents' daily orders limit (0 = no limit)
router.get(
  "/employees/:employeeID/daily-orders",
  isLoggedIn,
  isAutherized([...Object.values(AdminRole), ...Object.values(EmployeeRole)]),
  getAgentDailyOrders,
  /*
        #swagger.tags = ['Employees Routes']
        #swagger.description = 'A delivery agent\'s daily limit and the orders assigned to him today (resets at 12am Baghdad). limit 0 = no limit, remaining null.'
    */
);
router.patch(
  "/employees/delivery-agents/daily-limit",
  isLoggedIn,
  isAutherized([EmployeeRole.COMPANY_MANAGER]),
  setAgentsDailyLimit,
  /*
        #swagger.tags = ['Employees Routes']
        #swagger.description = 'Sets one daily orders limit for all the company\'s delivery agents, or one branch\'s (branchID). 0 = no limit.'
        #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['limit'], properties: {limit: {type: 'integer', minimum: 0}, branchID: {type: 'integer'}}}}}}
    */
);

router.route("/employees/:employeeID").get(
  isLoggedIn,
  isAutherized([
    EmployeeRole.COMPANY_MANAGER,
    AdminRole.ADMIN,
    AdminRole.ADMIN_ASSISTANT,
    // TODO: Remove later
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  employeesController.getEmployee,
  /*
        #swagger.tags = ['Employees Routes']
    */
);

router.route("/employees/:employeeID").patch(
  isLoggedIn,
  isAutherized([
    EmployeeRole.COMPANY_MANAGER,
    AdminRole.ADMIN,
    AdminRole.ADMIN_ASSISTANT,
    EmployeeRole.CLIENT,
    EmployeeRole.CLIENT_ASSISTANT,
    EmployeeRole.BRANCH_MANAGER,
  ]),
  // upload.single("avatar"),
  // upload.single("idCard"),
  // upload.single("residencyCard"),
  upload.fields([
    {name: "avatar", maxCount: 1},
    {name: "idCard", maxCount: 1},
    {name: "residencyCard", maxCount: 1},
  ]),
  // upload.none(),
  employeesController.updateEmployee,
  /*
        #swagger.tags = ['Employees Routes']

        #swagger.requestBody = {
            required: true,
            content: {
                "application/json": {
                    schema: { $ref: "#/components/schemas/EmployeeUpdateSchema" },
                    examples: {
                        EmployeeUpdateExample: { $ref: "#/components/examples/EmployeeUpdateExample" }
                    }
                }
            }
        }
    */
);

router.route("/employees/:employeeID").delete(
  isLoggedIn,
  isAutherized([
    EmployeeRole.COMPANY_MANAGER,
    AdminRole.ADMIN,
    AdminRole.ADMIN_ASSISTANT,
    EmployeeRole.CLIENT,
    EmployeeRole.CLIENT_ASSISTANT,
  ]),
  employeesController.deleteEmployee,
  /*
        #swagger.tags = ['Employees Routes']
    */
);

router.route("/employees/:employeeID/deactivate").patch(
  isLoggedIn,
  isAutherized([
    EmployeeRole.COMPANY_MANAGER,
    EmployeeRole.BRANCH_MANAGER,
    AdminRole.ADMIN,
    AdminRole.ADMIN_ASSISTANT,
    EmployeeRole.CLIENT,
    EmployeeRole.CLIENT_ASSISTANT,
  ]),
  employeesController.deactivateEmployee,
  /*
        #swagger.tags = ['Employees Routes']
    */
);

router.route("/employees/:employeeID/reactivate").patch(
  isLoggedIn,
  //TODO: Maybe add All Employee Roles for profile update
  isAutherized(
    [EmployeeRole.COMPANY_MANAGER, AdminRole.ADMIN, AdminRole.ADMIN_ASSISTANT],
    [Permission.REACTIVE_EMPLOYEE],
  ),
  employeesController.reactivateEmployee,
  /*
        #swagger.tags = ['Employees Routes']
    */
);

export default router;
