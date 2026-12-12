import {AdminRole, ClientRole, EmployeeRole, Prisma} from "@prisma/client";
import {AppError} from "../../lib/AppError";
import {catchAsync} from "../../lib/catchAsync";
import type {loggedInUserType} from "../../types/user";
import {StoreCreateSchema, StoreUpdateSchema} from "./stores.dto";
import {StoresRepository} from "./stores.repository";
import {EmployeesRepository} from "../employees/employees.repository";
import {prisma} from "../../database/db";

const storesRepository = new StoresRepository();
const employeesRepository = new EmployeesRepository();

const STORE_HAS_ORDERS = "لا يمكن حذف هذا المتجر لأن عليه طلبات";

export class StoresController {
  createStore = catchAsync(async (req, res) => {
    const storeData = StoreCreateSchema.parse(req.body);
    const companyID = +res.locals.user.companyID;
    const loggedInUser = res.locals.user as loggedInUserType;

    // A client (or their assistant) adds stores to their own account only,
    // whatever clientID the request carries.
    if (loggedInUser.role === ClientRole.CLIENT) {
      storeData.clientID = loggedInUser.id;
    } else if (
      loggedInUser.role === EmployeeRole.CLIENT_ASSISTANT &&
      loggedInUser.clientId
    ) {
      storeData.clientID = loggedInUser.clientId;
    }

    let logo: string | undefined;
    if (req.file) {
      const file = req.file as Express.MulterS3.File;
      logo = file.location;
    }

    const createdStore = await storesRepository.createStore(companyID, {
      ...storeData,
      logo,
    });

    res.status(200).json({
      status: "success",
      data: createdStore,
    });
  });

  getAllStores = catchAsync(async (req, res) => {
    // Filters
    const loggedInUser = res.locals.user as loggedInUserType;
    let companyID: number | undefined;
    let name: string | undefined;
    let inquiryStoresIDs: number[] | undefined = undefined;

    if (req.query.name) {
      name = req.query.name + "";
    }
    if (Object.keys(AdminRole).includes(loggedInUser.role)) {
      companyID = req.query.company_id ? +req.query.company_id : undefined;
    } else if (loggedInUser.companyID) {
      companyID = loggedInUser.companyID;
    }

    let clientID: number | undefined;
    if (loggedInUser.role === ClientRole.CLIENT) {
      clientID = loggedInUser.id;
    } else if (req.query.client_id) {
      clientID = +req.query.client_id;
    }

    let clientAssistantID = req.query.client_assistant_id
      ? +req.query.client_assistant_id
      : undefined;
    // if (loggedInUser.role === EmployeeRole.CLIENT_ASSISTANT) {
    //   clientAssistantID = loggedInUser.id;
    // }

    if (
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT" ||
      loggedInUser.role === "CLIENT_ASSISTANT"
    ) {
      const employee = await prisma.employee.findUnique({
        where: {
          id: loggedInUser.id,
        },
        select: {
          inquiryStores: true,
        },
      });
      inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
    }
    if (loggedInUser.role === "INQUIRY_EMPLOYEE") {
      const employee = await prisma.employee.findUnique({
        where: {
          id: loggedInUser.id,
        },
        select: {
          mainEmergency: true,
        },
      });
      if (employee?.mainEmergency) {
        res.status(200).json({
          status: "success",
          page: 0,
          pagesCount: 0,
          data: [],
        });
      }
    }
    // Show only stores of the same branch as the logged in user
    let branchID: number | undefined = req.query.branch_id
      ? +req.query.branch_id
      : undefined;
    if (
      loggedInUser.role !== EmployeeRole.COMPANY_MANAGER &&
      loggedInUser.role !== AdminRole.ADMIN &&
      loggedInUser.role !== AdminRole.ADMIN_ASSISTANT
    ) {
      const employee = await employeesRepository.getEmployee({
        employeeID: loggedInUser.id,
      });

      if (!loggedInUser.mainRepository) {
        branchID = employee?.branch?.id;
      }
    }

    const minified = req.query.minified
      ? req.query.minified === "true"
      : undefined;

    const deleted = (req.query.deleted as string) || "false";

    let size = req.query.size ? +req.query.size : 10;
    if (size > 500 && minified !== true) {
      size = 10;
    }
    let page = 1;
    if (
      req.query.page &&
      !Number.isNaN(+req.query.page) &&
      +req.query.page > 0
    ) {
      page = +req.query.page;
    }

    const {stores, pagesCount} = await storesRepository.getAllStoresPaginated({
      page: page,
      size: size,
      deleted: deleted,
      clientID,
      clientAssistantID,
      companyID: companyID,
      minified: minified,
      branchID: branchID,
      name: name,
      inquiryStoresIDs,
    });

    // The client app offers "delete" only on stores without orders. Worked
    // out per request (not cached): a store's first order changes it.
    let data: unknown[] = stores;
    if (
      req.query.with_orders === "true" &&
      loggedInUser.role === ClientRole.CLIENT &&
      stores.length
    ) {
      const list = stores as ({id: number} | null)[];
      const withOrders = await storesRepository.storesWithOrders(
        loggedInUser.id,
        list.flatMap((store) => (store ? [store.id] : [])),
      );
      data = list.map((store) =>
        store ? {...store, hasOrders: withOrders.has(store.id)} : store,
      );
    }

    res.status(200).json({
      status: "success",
      page: page,
      pagesCount: pagesCount,
      data,
    });
  });

  getAllClientStores = catchAsync(async (req, res) => {
    // Filters
    const loggedInUser = res.locals.user as loggedInUserType;
    let companyID: number | undefined;
    let name: string | undefined;

    if (req.query.name) {
      name = req.query.name + "";
    }
    if (Object.keys(AdminRole).includes(loggedInUser.role)) {
      companyID = req.query.company_id ? +req.query.company_id : undefined;
    } else if (loggedInUser.companyID) {
      companyID = loggedInUser.companyID;
    }

    let clientID: number | undefined;

    clientID = loggedInUser.id;

    const deleted = "false";

    const {stores} = await storesRepository.getAllClientStoresPaginated({
      deleted: deleted,
      clientID,
      companyID: companyID,
      name: name,
    });

    res.status(200).json({
      status: "success",
      data: stores,
    });
  });

  getStore = catchAsync(async (req, res) => {
    const storeID = +req.params.storeID;

    const store = await storesRepository.getStore({
      storeID: storeID,
    });

    res.status(200).json({
      status: "success",
      data: store,
    });
  });

  updateStore = catchAsync(async (req, res) => {
    const storeID = +req.params.storeID;

    let logo: string | undefined;
    if (req.file) {
      const file = req.file as Express.MulterS3.File;
      logo = file.location;
    }

    const storeData = StoreUpdateSchema.parse(req.body);

    const store = await storesRepository.updateStore({
      storeID: storeID,
      storeData: {...storeData, logo},
    });

    res.status(200).json({
      status: "success",
      data: store,
    });
  });

  deleteStore = catchAsync(async (req, res) => {
    const storeID = +req.params.storeID;
    const loggedInUser = res.locals.user as loggedInUserType;

    const store = Number.isInteger(storeID)
      ? await prisma.store.findUnique({
          where: {id: storeID},
          select: {id: true, clientId: true, companyId: true},
        })
      : null;
    const isAdmin = Object.keys(AdminRole).includes(loggedInUser.role);
    if (
      !store ||
      (!isAdmin && store.companyId !== loggedInUser.companyID) ||
      // A client deletes only their own stores
      (loggedInUser.role === ClientRole.CLIENT &&
        store.clientId !== loggedInUser.id)
    ) {
      throw new AppError("المتجر غير موجود", 404);
    }

    // Only a store that never had an order can be deleted
    const withOrders = await storesRepository.storesWithOrders(store.clientId, [
      store.id,
    ]);
    if (withOrders.size) throw new AppError(STORE_HAS_ORDERS, 400);

    try {
      await storesRepository.deleteStore({
        storeID: storeID,
      });
    } catch (error) {
      // Still referenced (an order of another client, products…)
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2003"
      ) {
        throw new AppError(
          "لا يمكن حذف هذا المتجر لأنه مرتبط بطلبات أو منتجات",
          400,
        );
      }
      throw error;
    }

    res.status(200).json({
      status: "success",
    });
  });

  deactivateStore = catchAsync(async (req, res) => {
    const storeID = +req.params.storeID;
    const loggedInUserID = +res.locals.user.id;

    await storesRepository.deactivateStore({
      storeID: storeID,
      deletedByID: loggedInUserID,
    });

    res.status(200).json({
      status: "success",
    });
  });

  reactivateStore = catchAsync(async (req, res) => {
    const storeID = +req.params.storeID;

    await storesRepository.reactivateStore({
      storeID: storeID,
    });

    res.status(200).json({
      status: "success",
    });
  });
}
