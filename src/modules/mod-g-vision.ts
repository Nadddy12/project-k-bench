import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProviderAdapter, TestCaseResult } from '../types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VISION_DIR = path.resolve(__dirname, '../fixtures/vision');

interface VisionCase {
  id: string;
  label: string;
  filename: string;
  prompt: string;
  requiredFields: Array<{ name: string; pattern: RegExp }>;
}

const VISION_CASES: VisionCase[] = [
  {
    id: 'G1_receipt_ocr',
    label: 'Retail Receipt OCR (Vendor, Receipt #, Date, Total TTC, Card)',
    filename: '01_receipt.png',
    prompt:
      'Extract all text and line items from this receipt into clean Markdown, including vendor name, date, receipt number, subtotal, TVA, total TTC, and payment method.',
    requiredFields: [
      { name: 'vendor', pattern: /lumi[eè]re/i },
      { name: 'receiptNo', pattern: /RC-88412/i },
      { name: 'date', pattern: /2026-12-03/ },
      { name: 'espresso', pattern: /(?:2x?\s*)?espresso[^\r\n]*5[.,]40/i },
      { name: 'croissant', pattern: /croissant[^\r\n]*2[.,]10/i },
      { name: 'sandwich', pattern: /sandwich[^\r\n]*7[.,]85/i },
      { name: 'subtotal', pattern: /subtotal[^\r\n]*15[.,]35/i },
      { name: 'tax', pattern: /(?:tva|tax)[^\r\n]*1[.,]54/i },
      { name: 'total', pattern: /16[.,]89/ },
      { name: 'card', pattern: /4921/ },
    ],
  },
  {
    id: 'G2_invoice_ocr',
    label: 'Multi-Line Invoice OCR (Invoice #, PO Ref, Due Date, Qty, Total Due, IBAN)',
    filename: '02_invoice.png',
    prompt:
      'Convert this commercial invoice into clean Markdown preserving every header field, line item, quantity, unit price, total due, and payment details.',
    requiredFields: [
      { name: 'vendor', pattern: /helios/i },
      { name: 'invoiceNo', pattern: /INV-2026-7731/i },
      { name: 'poRef', pattern: /PO-2026-912/i },
      { name: 'dueDate', pattern: /2027-01-05/ },
      { name: 'qty15', pattern: /\b15\b/ },
      { name: 'sensorLine', pattern: /thermonode[^\r\n]*\b15\b[^\r\n]*240[.,]00[^\r\n]*3[,\s]?600/i },
      { name: 'setupLine', pattern: /calibration[^\r\n]*\b1\b[^\r\n]*450[.,]00[^\r\n]*450[.,]00/i },
      { name: 'totalDue', pattern: /4[,\s]?050/ },
      { name: 'iban', pattern: /8821/ },
    ],
  },
  {
    id: 'G3_kpi_table_ocr',
    label: 'Structured Markdown Table Extraction (4 Hubs x 4 Columns)',
    filename: '03_kpi_table.png',
    prompt:
      'Extract the table in this image into a valid GitHub-Flavored Markdown table preserving every hub name, shipment count, on-time percentage, and average dwell time.',
    requiredFields: [
      { name: 'mdTable', pattern: /\|.*\|.*\|/ },
      { name: 'lyon', pattern: /lyon[^\r\n]*412[^\r\n]*97\.4%[^\r\n]*38/i },
      { name: 'marseille', pattern: /marseille[^\r\n]*289[^\r\n]*94\.1%[^\r\n]*52/i },
      { name: 'rotterdam', pattern: /rotterdam[^\r\n]*530[^\r\n]*98\.8%[^\r\n]*29/i },
      { name: 'antwerp', pattern: /antwerp[^\r\n]*195[^\r\n]*95\.6%[^\r\n]*44/i },
    ],
  },
  {
    id: 'G4_arabic_rtl_ocr',
    label: 'Arabic RTL Memo OCR (Arabic Name, Ref #, Dates, EUR Amount)',
    filename: '04_arabic_rtl_memo.png',
    prompt:
      'Extract all Arabic and English text from this administrative memo accurately into clean Markdown, preserving exact Arabic names, reference code, dates, and EUR amount.',
    requiredFields: [
      { name: 'memoRef', pattern: /MEMO-AR-2026-409/i },
      { name: 'date1', pattern: /2026-12-04|04-12-2026/ },
      { name: 'amount', pattern: /28[,\s]?500/ },
      { name: 'arabicOwner', pattern: /كريم\s+بنعلي/ },
      { name: 'arabicHeading', pattern: /مذكرة\s+إدارية\s+رسمية/ },
      { name: 'arabicReferenceLabel', pattern: /المرجع/ },
      { name: 'arabicDeadlineLabel', pattern: /الموعد\s+النهائي/ },
      { name: 'deadline', pattern: /2026-12-18|18-12-2026/ },
    ],
  },
];

function isVisionUnsupportedError(error: string | undefined): boolean {
  if (!error) return false;
  return /does not support vision|vision is not supported|multimodal.*not supported|cannot process images|missing data required for image input|images? (?:are |is )?not supported|HTTP 400.*(?:vision|image|multimodal)/i.test(
    error,
  );
}

/**
 * Module G: Vision OCR & Document Extraction (Replacement Check for deleted deepseek-ocr).
 * Sends 4 brand-new synthetic PNG fixtures at num_ctx=32768 (think: false, matching Project K OcrService)
 * and grades exact field extraction + image token cost + speed.
 */
export async function runModuleGVision(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
): Promise<TestCaseResult[]> {
  const results: TestCaseResult[] = [];

  for (let i = 0; i < VISION_CASES.length; i++) {
    const vc = VISION_CASES[i]!;
    const imgPath = path.join(VISION_DIR, vc.filename);
    const base64 = (await readFile(imgPath)).toString('base64');

    const res = await provider.chat({
      model,
      messages: [
        {
          role: 'user',
          content: vc.prompt,
          images: [base64],
        },
      ],
      think: false,
      numCtx,
      numPredict: 1500,
    });

    if (isVisionUnsupportedError(res.error)) {
      console.warn(
        `  [Vision] Model "${model}" does not support vision — marking Module G as Vision Not Supported (SKIP).`,
      );
      for (let j = i; j < VISION_CASES.length; j++) {
        const skippedCase = VISION_CASES[j]!;
        results.push({
          id: skippedCase.id,
          module: 'G',
          label: `${skippedCase.label} [SKIPPED: vision not supported]`,
          passed: false,
          skipped: true,
          score: 0,
          maxScore: 0,
          details: `Vision not supported by ${model} (${res.error})`,
          metrics: {
            matchedFields: 0,
            totalFields: 0,
            visionSupported: false,
          },
          transcript:
            j === i
              ? [
                  {
                    step: `${skippedCase.id} (${skippedCase.filename})`,
                    prompt: skippedCase.prompt,
                    reply: `Vision not supported: ${res.error}`,
                  },
                ]
              : undefined,
        });
      }
      return results;
    }

    let matched = 0;
    const missing: string[] = [];

    if (!res.error) {
      for (const f of vc.requiredFields) {
        if (f.pattern.test(res.content)) {
          matched += 1;
        } else {
          missing.push(f.name);
        }
      }
    }

    const total = vc.requiredFields.length;
    const passed = !res.error && matched === total;

    results.push({
      id: vc.id,
      module: 'G',
      label: vc.label,
      passed,
      score: matched,
      maxScore: total,
      details: res.error
        ? `ERROR: ${res.error}`
        : `${matched}/${total} fields | prompt=${res.promptEvalCount}t, ttft=${res.ttftSec.toFixed(2)}s, gen=${res.genTokPerSec.toFixed(1)}t/s, wall=${res.wallTimeSec.toFixed(2)}s${missing.length ? ` | missing: ${missing.join(',')}` : ''}`,
      metrics: {
        matchedFields: matched,
        totalFields: total,
        promptTokens: res.promptEvalCount,
        ttftSec: Number(res.ttftSec.toFixed(2)),
        genTokPerSec: Number(res.genTokPerSec.toFixed(1)),
        wallTimeSec: Number(res.wallTimeSec.toFixed(2)),
      },
      transcript: [
        {
          step: `${vc.id} (${vc.filename})`,
          prompt: vc.prompt,
          reply: res.content || res.error || '(empty)',
        },
      ],
    });
  }

  return results;
}
