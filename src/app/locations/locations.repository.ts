import type {Governorate, Prisma} from "@prisma/client";
import {prisma} from "../../database/db";
import type {loggedInUserType} from "../../types/user";
import type {LocationCreateType, LocationUpdateType} from "./locations.dto";
import {locationReform, locationSelect} from "./locations.responses";
import {redis} from "../../lib/redis";

export const governorateArabicNames = {
  AL_ANBAR: "الأنبار",
  BABIL: "بابل الحلة",
  BAGHDAD: "بغداد",
  BASRA: "البصرة",
  DHI_QAR: "الناصرية ذي قار",
  AL_QADISIYYAH: "الديوانية",
  DIYALA: "ديالى",
  DUHOK: "دهوك",
  ERBIL: "أربيل",
  KARBALA: "كربلاء",
  KIRKUK: "كركوك",
  MAYSAN: "العمارة ميسان",
  MUTHANNA: "السماوة المثنى",
  NAJAF: "النجف",
  NINAWA: "موصل",
  SALAH_AL_DIN: "صلاح الدين",
  SULAYMANIYAH: "السليمانية",
  WASIT: "الكوت واسط",
  BABIL_COMPANIES: "شركات بابل",
};

// Labels used before the governorate names were renamed. A location named after
// its governorate with the old label is still the governorate's default location.
const governorateLegacyArabicNames: Partial<
  Record<keyof typeof governorateArabicNames, string[]>
> = {
  BABIL: ["بابل"],
  DHI_QAR: ["ذي قار"],
  AL_QADISIYYAH: ["القادسية"],
  MAYSAN: ["ميسان"],
  MUTHANNA: ["المثنى"],
  NINAWA: ["نينوى"],
  WASIT: ["واسط"],
};

/** True when the location carries the governorate's own name (current or old). */
export const isGovernorateNamedLocation = (
  name: string,
  governorate: keyof typeof governorateArabicNames,
) => {
  const value = name.trim();
  return (
    value === governorateArabicNames[governorate] ||
    (governorateLegacyArabicNames[governorate] ?? []).includes(value)
  );
};

export class LocationsRepository {
  locationsCacheKey(filters: {
    page: number;
    size: number;
    search?: string;
    branchID?: number;
    governorate?: Governorate;
    deliveryAgentID?: number;
    companyID?: number;
    minified?: boolean;
  }) {
    return `locations:${JSON.stringify({
      page: filters.page,
      size: filters.size,
      search: filters.search ?? null,
      branchID: filters.branchID ?? null,
      governorate: filters.governorate ?? null,
      deliveryAgentID: filters.deliveryAgentID ?? null,
      companyID: filters.companyID ?? null,
      minified: filters.minified ?? false,
    })}`;
  }

  async createLocation(
    loggedInUser: loggedInUserType,
    data: LocationCreateType,
  ) {
    const companyID = loggedInUser.companyID;

    const createdLocation = await prisma.location.create({
      data: {
        name: data.name,
        governorate: data.governorate,
        governorateAr: governorateArabicNames[data.governorate],
        remote: data.remote,
        branch: {
          connect: {
            id: data.branchID,
          },
        },
        deliveryAgentsLocations: data.deliveryAgentsIDs
          ? {
              create: data.deliveryAgentsIDs?.map((id) => {
                return {
                  deliveryAgent: {
                    connect: {
                      id: id,
                    },
                  },
                  company: {
                    connect: {
                      id: loggedInUser.companyID as number,
                    },
                  },
                };
              }),
            }
          : undefined,
        company: companyID
          ? {
              connect: {
                id: companyID,
              },
            }
          : undefined,
      },
      select: locationSelect,
    });
    const keys = await redis.keys("locations:*");
    if (keys.length) {
      await redis.del(keys);
    }
    return locationReform(createdLocation);
  }

  async getAllLocationsPaginated(filters: {
    page: number;
    size: number;
    search?: string;
    branchID?: number;
    governorate?: Governorate;
    deliveryAgentID?: number;
    companyID?: number;
    minified?: boolean;
  }) {
    const where = {
      AND: [
        {
          name: {
            contains: filters.search,
          },
        },
        {
          branch:
            filters.minified === true
              ? undefined
              : {
                  id: filters.branchID,
                },
        },
        {
          governorate: filters.governorate,
        },
        {
          deliveryAgentsLocations: filters.deliveryAgentID
            ? {
                some: {
                  deliveryAgent: {
                    id: filters.deliveryAgentID,
                  },
                },
              }
            : undefined,
        },
        {
          company: {
            id: filters.companyID,
          },
        },
      ],
    } satisfies Prisma.LocationWhereInput;

    const cacheKey = this.locationsCacheKey(filters);

    const cached = await redis.get(cacheKey);

    if (cached) {
      return JSON.parse(cached) as {
        locations: any[];
        pagesCount: number;
      };
    }

    let result;
    if (filters.minified === true) {
      const paginatedLocations = await prisma.location.findManyPaginated(
        {
          where: where,
          select: {
            id: true,
            name: true,
            governorate: true,
            branchId: true,
          },
        },
        {
          page: 1,
          size: 10000,
        },
      );
      result = {
        locations: paginatedLocations.data,
        pagesCount: paginatedLocations.pagesCount,
      };
    } else {
      const paginatedLocations = await prisma.location.findManyPaginated(
        {
          where: where,
          orderBy: {
            id: "desc",
          },
          select: {
            ...locationSelect,
            // This makes sure that only delivery agents that belong to the loggedin user company are returned
            deliveryAgentsLocations: {
              select: locationSelect.deliveryAgentsLocations.select,
              where: {
                company: {
                  id: filters.companyID,
                },
              },
            },
          },
        },
        {
          page: filters.page,
          size: filters.size,
          withCount: true,
        },
      );

      result = {
        locations: paginatedLocations.data.map(locationReform),
        pagesCount: paginatedLocations.pagesCount,
      };
    }

    await redis.set(cacheKey, JSON.stringify(result), "EX", 60 * 60 * 24 * 2);

    return result;
  }

  async getLocation(data: {locationID: number}) {
    const location = await prisma.location.findUnique({
      where: {
        id: data.locationID,
      },
      select: locationSelect,
    });
    return locationReform(location);
  }

  async updateLocation(data: {
    loggedInUser: loggedInUserType;
    locationID: number;
    locationData: LocationUpdateType;
  }) {
    const location = await prisma.location.update({
      where: {
        id: data.locationID,
      },
      data: {
        name: data.locationData.name,
        governorate: data.locationData.governorate,
        governorateAr: data.locationData.governorate
          ? governorateArabicNames[data.locationData.governorate]
          : undefined,
        remote: data.locationData.remote,
        branch: data.locationData.branchID
          ? {
              connect: {
                id: data.locationData.branchID,
              },
            }
          : undefined,
        deliveryAgentsLocations: data.locationData.deliveryAgentsIDs
          ? {
              deleteMany: {
                locationId: data.locationID,
                companyId: data.loggedInUser.companyID as number,
              },
              create: data.locationData.deliveryAgentsIDs?.map((id) => {
                return {
                  deliveryAgent: {
                    connect: {
                      id: id,
                    },
                  },
                  company: {
                    connect: {
                      id: data.loggedInUser.companyID as number,
                    },
                  },
                };
              }),
            }
          : undefined,
      },
      select: locationSelect,
    });
    const keys = await redis.keys("locations:*");
    if (keys.length) {
      await redis.del(keys);
    }
    return locationReform(location);
  }

  async deleteLocation(data: {locationID: number}) {
    await prisma.location.delete({
      where: {
        id: data.locationID,
      },
    });
    const keys = await redis.keys("locations:*");
    if (keys.length) {
      await redis.del(keys);
    }
    return true;
  }

  async publicGetAllLocations(governorate?: Governorate) {
    const locations = await prisma.location.findMany({
      where: {
        governorate: governorate || undefined,
        companyId: 16,
      },
      select: {
        id: true,
        name: true,
      },
    });
    return locations;
  }
}
