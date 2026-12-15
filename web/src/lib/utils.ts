import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** shadcn/ui's class helper. */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

/** Below 768 px the layout is narrow (NFR8, AC3.10.1). */
export const NARROW_QUERY = '(max-width: 767px)';
