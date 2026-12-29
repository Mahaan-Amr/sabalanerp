'use client';
import { useInView } from 'framer-motion';
import { useRef, type ReactNode } from 'react';

type RevealProps = {
  children: ReactNode;
  className?: string;
  delay?: number;
};

export function Reveal({ children, className = '', delay = 0 }: RevealProps) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref, { once: true, margin: '-80px' });

  return (
    <div
      ref={ref}
      className={`public-reveal ${className}`}
      data-visible={visible}
      style={{ animationDelay: `${delay}s` }}
    >
      {children}
    </div>
  );
}

export function MotionDiv({ children, className = '', delay = 0 }: RevealProps) {
  return (
    <div className={`public-intro ${className}`} style={{ animationDelay: `${delay}s` }}>
      {children}
    </div>
  );
}
