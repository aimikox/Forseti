import type { LucideIcon } from 'lucide-react';

export function Icon({ name: Component, size = 18, className }: { name: LucideIcon; size?: number; className?: string }) {
  return <Component size={size} strokeWidth={2} className={className} aria-hidden="true" />;
}
