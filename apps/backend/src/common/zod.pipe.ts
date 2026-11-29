import { PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

// Use as @Body(new ZodPipe(schema)). A failed parse throws ZodError, which the filter turns into VALIDATION.
export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    return this.schema.parse(value);
  }
}
