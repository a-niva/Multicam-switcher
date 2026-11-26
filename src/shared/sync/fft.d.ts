// Minimal typings for fft.js (https://github.com/indutny/fft.js), radix-4 complex FFT.
declare module 'fft.js' {
  export default class FFT {
    /** size must be a power of two > 1. */
    constructor(size: number);
    readonly size: number;
    /** Interleaved complex array [re0, im0, re1, im1, ...] of length 2 * size. */
    createComplexArray(): number[];
    /** Real input (length size) -> interleaved complex. */
    toComplexArray(input: ArrayLike<number>, storage?: number[]): number[];
    fromComplexArray(complex: ArrayLike<number>, storage?: number[]): number[];
    completeSpectrum(spectrum: number[]): void;
    transform(output: number[] | Float64Array, input: ArrayLike<number>): void;
    realTransform(output: number[] | Float64Array, input: ArrayLike<number>): void;
    inverseTransform(output: number[] | Float64Array, input: ArrayLike<number>): void;
  }
}
