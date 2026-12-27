import { TROUBLES } from "@sowuu/core/messages";
import type { Trouble } from "@sowuu/core/reports";
import { t } from "@sowuu/ui";

export const textOf = ({ kind, message }: Trouble): string => t(message ?? TROUBLES[kind]);
