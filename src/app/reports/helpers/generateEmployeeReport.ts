import fs from "node:fs/promises";
import {isOfflineMode} from "../../../config";
import path from "node:path";
import {AppError} from "../../../lib/AppError";
import {generateHTML} from "../../../lib/generateHTML";
import {generatePDF} from "../../../lib/generatePDF";
import {Logger} from "../../../lib/logger";
import type {reportReform} from "../reports.responses";
import {uploadPdfToSpaces} from "../../../lib/uploadPdfToSpaces";
import {prisma} from "../../../database/db";

export const generateEmployeeReport = async (
  reportData: ReturnType<typeof reportReform>,
  clients: {
    clientId: number;
    clientName: string | null;
    baghdadOrderCost: number;
    govOrderCost: number;
    baghdadCount: number;
    govCount: number;
    baghdadTotal: number;
    govTotal: number;
    deliveredCount: number;
    total: number;
  }[],
) => {
  const STATIC_DIR =
    process.env.NODE_ENV === "production"
      ? path.join(process.cwd(), "build/static")
      : path.join(process.cwd(), "src/static");

  try {
    let templatePath = "";
    templatePath = path.join(STATIC_DIR, "templates/employeeReport.hbs");

    const template = await fs.readFile(templatePath, "utf8");
    const css = await fs.readFile(
      path.join(STATIC_DIR, "styles/reportStyle.css"),
      "utf8",
    );

    const html = await generateHTML(template, {reportData, clients});

    const pdf = await generatePDF(html, css);

    // Offline device: keep no copy online (the PDF is generated again when opened).
    if (isOfflineMode) return pdf;

    const pdfUrl = await uploadPdfToSpaces(pdf, reportData?.id!!);

    await prisma.report.update({
      where: {id: reportData?.id},
      data: {
        url: pdfUrl,
      },
    });
    return pdf;
  } catch (error) {
    Logger.error(error);
    throw new AppError("حدث خطأ أثناء انشاء ملف ال pdf", 500);
  }
};
