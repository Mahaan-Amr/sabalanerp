import clsx from "clsx";
import type { ComponentProps } from "react";

type ActionProps = ComponentProps<"button"> & {
  variant?: "solid" | "outline" | "danger" | "choice";
};

export function InquiryButton({ className, variant = "outline", ...props }: ActionProps) {
  return <button className={clsx("inquiry-action", `inquiry-action-${variant}`, className)} {...props} />;
}

export function InquiryInput({ className, ...props }: ComponentProps<"input">) {
  return <input className={clsx("inquiry-field", className)} {...props} />;
}

export function InquiryTextarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={clsx("inquiry-field", className)} {...props} />;
}
