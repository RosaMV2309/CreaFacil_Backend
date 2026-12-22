-- Abonos (4.8a, borrador DERCAS v1.1 §6). El cliente puede pagar en varios abonos.
-- NO borra ni modifica ningún pago guardado. Tras integrar (con respaldo previo): npm run db:deploy
--
-- 1) Tipo nuevo ABONO (los pagos anteriores siguen como ANTICIPO o SALDO y cuentan como abonos).
ALTER TYPE "TipoPago" ADD VALUE 'ABONO';

-- 2) Ya no hay «un solo anticipo y un solo saldo vigentes por pedido». El tope (nunca pagar más de
--    lo que falta) lo comprueba la API dentro de una transacción que bloquea el pedido.
DROP INDEX "pagos_pedido_id_tipo_vigente_key";

-- 3) La comprobación de vigencia admite tipo_vigente NULL en los abonos nuevos. Se mantienen la
--    referencia y el archivo vigentes (sus índices únicos siguen bloqueando los duplicados).
ALTER TABLE "pagos" DROP CONSTRAINT "pagos_vigencia_coherente";
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_vigencia_coherente" CHECK (
  ("estado" = 'RECHAZADO' AND "referencia_vigente" IS NULL AND "hash_vigente" IS NULL
     AND "tipo_vigente" IS NULL AND "motivo_rechazo" IS NOT NULL)
  OR ("estado" <> 'RECHAZADO'
     AND ("tipo_vigente" IS NULL OR "tipo_vigente" = "tipo")
     AND "referencia_vigente" IS NOT DISTINCT FROM "referencia"
     AND "hash_vigente" IS NOT DISTINCT FROM "hash_comprobante")
);
-- «pagos_monto_positivo» (monto > 0) no se toca: sigue vigente.
