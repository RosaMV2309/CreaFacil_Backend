-- RF-20 (6.1): avisos de abono confirmado y rechazado. Solo aditiva.
ALTER TYPE "TipoNotificacion" ADD VALUE 'ABONO_CONFIRMADO';
ALTER TYPE "TipoNotificacion" ADD VALUE 'ABONO_RECHAZADO';
