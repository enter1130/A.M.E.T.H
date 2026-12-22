// 技術驗證 111：讀文件加上 outputSchema 後，計算的說明差在哪（不呼叫模型）
import fs from 'node:fs';
import { createCodeModeInstructions, createTool } from '@mastra/core/tools';
import { it } from 'vitest';
import { z } from 'zod';
import { readDocumentSpec } from '../../packages/tools/src/files.js';

export const ReadDocumentOut = z.object({
  path: z.string(),
  pages: z.number(),
  next: z.string().optional(),
  content: z.string(),
  images: z.array(z.string()).optional(),
});

const make = (withOut: boolean) =>
  createCodeModeInstructions({
    tools: {
      readDocument: createTool({
        ...readDocumentSpec,
        ...(withOut ? { outputSchema: ReadDocumentOut } : {}),
        execute: async () => ({}) as never,
      }),
    },
  });

it('前後的說明', () => {
  fs.writeFileSync('spikes/111-read-document-output/out-instructions.txt', `=== 現在 ===\n${make(false)}\n\n=== 加上 ===\n${make(true)}\n`);
});
