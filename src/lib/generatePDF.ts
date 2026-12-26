import type {PDFOptions, WaitForOptions} from "puppeteer";
import {AppError} from "./AppError";
import {Logger} from "./logger";
import {getBrowser} from "./puppeteerInstance";

export const generatePDF = async (
  html: string,
  css?: string,
  options: Pick<PDFOptions, "landscape" | "format"> & Pick<WaitForOptions, "waitUntil"> = {landscape: true}
) => {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    // Receipt PDFs wait for the company logo; other callers keep the fast default.
    await page.setContent(
      `
      <style>${css ?? ""}</style>
      ${html}
    `,
      {
        waitUntil: options.waitUntil ?? "domcontentloaded",
      }
    );

    const pdf = await page.pdf({
      format: options.format ?? "A4",
      landscape: options.landscape,
      printBackground: true,
      // Untagged: same pages, but Chrome skips building the accessibility tree (on by
      // default in Puppeteer 22): about twice as fast and a file about 3x smaller.
      tagged: false,
      margin: {
        top: "20px",
        right: "20px",
        bottom: "20px",
        left: "20px",
      },
    });

    return pdf;
  } catch (err) {
    Logger.error(err);
    throw new AppError("حدث خطأ أثناء انشاء ملف ال PDF", 500);
  } finally {
    await page.close().catch(() => {});
  }
};
