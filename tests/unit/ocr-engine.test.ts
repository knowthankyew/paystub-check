import { describe, it, expect, beforeEach, vi } from 'vitest';
import { performClientSideOCR, terminateOcrWorker } from '../../src/legal/ocr';

const { mockRecognize, mockTerminate, mockCreateWorker } = vi.hoisted(() => {
  const recognize = vi.fn();
  const terminate = vi.fn().mockResolvedValue(undefined);
  const createWorker = vi.fn(async () => ({
    recognize,
    terminate,
  }));
  return {
    mockRecognize: recognize,
    mockTerminate: terminate,
    mockCreateWorker: createWorker,
  };
});

vi.mock('tesseract.js', () => ({
  createWorker: mockCreateWorker,
}));

describe('PaystubCheck Client-Side OCR Engine (ocr-engine.test.ts)', () => {
  beforeEach(() => {
    mockRecognize.mockReset();
    mockTerminate.mockReset().mockResolvedValue(undefined);
    mockCreateWorker.mockClear();
  });

  it('executes local OCR with mocked tesseract.js and terminates active workers cleanly without unhandled rejection', async () => {
    // 1. Normal local-only OCR run completes and terminates its worker
    mockRecognize.mockResolvedValueOnce({ data: { text: 'Gross Pay: $2,500.00\nNet Pay: $1,950.00' } });
    const progressUpdates: Array<{ status: string; progress: number }> = [];
    const sampleBlob = new Blob(['fake-paystub-image'], { type: 'image/png' });

    const extracted = await performClientSideOCR(sampleBlob, (p) => progressUpdates.push(p));
    expect(extracted).toBe('Gross Pay: $2,500.00\nNet Pay: $1,950.00');
    expect(mockCreateWorker).toHaveBeenCalledWith(
      'eng',
      1,
      expect.objectContaining({
        workerPath: '/ocr/worker.min.js',
        corePath: '/ocr/tesseract-core-lstm.wasm.js',
        langPath: '/ocr/lang-data',
        cacheMethod: 'none',
      })
    );
    expect(mockTerminate).toHaveBeenCalledTimes(1);
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      status: 'OCR Complete!',
      progress: 1.0,
    });

    // 2. Calling terminateOcrWorker() while a worker is actively running terminates the live worker and aborts cleanly
    let resolveRecognize!: (value: { data: { text: string } }) => void;
    mockRecognize.mockImplementationOnce(
      () =>
        new Promise<{ data: { text: string } }>((resolve) => {
          resolveRecognize = resolve;
        })
    );

    const ocrPromise = performClientSideOCR(sampleBlob);
    const abortedExpectation = expect(ocrPromise).rejects.toThrow(
      'OCR operation aborted due to memory purge.'
    );

    // Wait for createWorker -> activeWorkers.add(worker) -> worker.recognize() to start
    await vi.waitFor(() => {
      expect(mockRecognize).toHaveBeenCalledTimes(2);
    });

    // Simulate worker.terminate() rejecting on cleanup to confirm zero unhandled rejections
    mockTerminate.mockRejectedValueOnce(new Error('worker already closed'));
    await expect(terminateOcrWorker()).resolves.toBeUndefined();
    expect(mockTerminate).toHaveBeenCalledTimes(2);

    resolveRecognize({ data: { text: 'late result after burn' } });
    await abortedExpectation;

    // 3. Idle terminateOcrWorker() when no workers are active resolves cleanly
    await expect(terminateOcrWorker()).resolves.toBeUndefined();
  });
});
