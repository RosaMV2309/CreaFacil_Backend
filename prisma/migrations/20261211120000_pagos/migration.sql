-- Pagos (borrador DERCAS v1.1): configuración de la cuenta, anticipo y pagos registrados.
-- Migración SOLO ADITIVA: enums nuevos, tablas nuevas y columnas NULL en "pedidos".
-- No borra ni renombra nada. Tras integrar: npm run db:deploy
-- CreateEnum
CREATE TYPE "TipoCuentaBancaria" AS ENUM ('AHORROS', 'CORRIENTE');

-- CreateEnum
CREATE TYPE "TipoPago" AS ENUM ('ANTICIPO', 'SALDO');

-- CreateEnum
CREATE TYPE "MetodoPago" AS ENUM ('TRANSFERENCIA', 'EFECTIVO');

-- CreateEnum
CREATE TYPE "EstadoPago" AS ENUM ('PENDIENTE_REVISION', 'CONFIRMADO', 'RECHAZADO');

-- AlterTable
ALTER TABLE "pedidos" ADD COLUMN     "anticipo_confirmado_en" TIMESTAMPTZ(3),
ADD COLUMN     "monto_anticipo" DECIMAL(12,2),
ADD COLUMN     "porcentaje_anticipo" INTEGER;

-- CreateTable
CREATE TABLE "configuracion_pagos" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "banco" VARCHAR(80) NOT NULL DEFAULT 'Banco Pichincha',
    "tipo_cuenta" "TipoCuentaBancaria" NOT NULL,
    "numero_cuenta" VARCHAR(20) NOT NULL,
    "titular" VARCHAR(120) NOT NULL,
    "cedula_titular" VARCHAR(10) NOT NULL,
    "porcentaje_anticipo" INTEGER NOT NULL DEFAULT 50,
    "plazo_anticipo_horas" INTEGER,
    "politica_devolucion" TEXT,
    "actualizada_por_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "configuracion_pagos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pagos" (
    "id" UUID NOT NULL,
    "pedido_id" UUID NOT NULL,
    "tipo" "TipoPago" NOT NULL,
    "metodo" "MetodoPago" NOT NULL,
    "monto" DECIMAL(12,2) NOT NULL,
    "estado" "EstadoPago" NOT NULL DEFAULT 'PENDIENTE_REVISION',
    "referencia" VARCHAR(40),
    "hash_comprobante" VARCHAR(64),
    "clave_comprobante" VARCHAR(300),
    "fecha_pago" DATE NOT NULL,
    "comentario" TEXT,
    "motivo_rechazo" TEXT,
    "registrado_por_id" UUID NOT NULL,
    "revisado_por_id" UUID,
    "revisado_en" TIMESTAMPTZ(3),
    "referencia_vigente" VARCHAR(40),
    "hash_vigente" VARCHAR(64),
    "tipo_vigente" "TipoPago",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pagos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pagos_referencia_vigente_key" ON "pagos"("referencia_vigente");

-- CreateIndex
CREATE UNIQUE INDEX "pagos_hash_vigente_key" ON "pagos"("hash_vigente");

-- CreateIndex
CREATE INDEX "pagos_estado_created_at_idx" ON "pagos"("estado", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pagos_pedido_id_tipo_vigente_key" ON "pagos"("pedido_id", "tipo_vigente");

-- AddForeignKey
ALTER TABLE "configuracion_pagos" ADD CONSTRAINT "configuracion_pagos_actualizada_por_id_fkey" FOREIGN KEY ("actualizada_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_registrado_por_id_fkey" FOREIGN KEY ("registrado_por_id") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_revisado_por_id_fkey" FOREIGN KEY ("revisado_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Restricciones que Prisma no modela (no generan drift).
ALTER TABLE "configuracion_pagos" ADD CONSTRAINT "configuracion_pagos_fila_unica" CHECK ("id" = 1);
ALTER TABLE "configuracion_pagos" ADD CONSTRAINT "configuracion_pagos_valores_validos" CHECK (
  "numero_cuenta" ~ '^[0-9]{6,20}$'
  AND "cedula_titular" ~ '^[0-9]{10}$'
  AND "porcentaje_anticipo" BETWEEN 1 AND 100
  AND ("plazo_anticipo_horas" IS NULL OR "plazo_anticipo_horas" > 0)
);
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_anticipo_valido" CHECK (
  ("porcentaje_anticipo" IS NULL OR "porcentaje_anticipo" BETWEEN 1 AND 100)
  AND ("monto_anticipo" IS NULL OR ("monto_anticipo" >= 0 AND "monto_anticipo" <= "precio_acordado"))
);
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_monto_positivo" CHECK ("monto" > 0);
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_efectivo_sin_referencia" CHECK (
  ("metodo" = 'EFECTIVO' AND "referencia" IS NULL AND "clave_comprobante" IS NULL AND "hash_comprobante" IS NULL)
  OR ("metodo" = 'TRANSFERENCIA' AND "referencia" IS NOT NULL)
);
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_vigencia_coherente" CHECK (
  ("estado" = 'RECHAZADO' AND "referencia_vigente" IS NULL AND "hash_vigente" IS NULL AND "tipo_vigente" IS NULL AND "motivo_rechazo" IS NOT NULL)
  OR ("estado" <> 'RECHAZADO' AND "tipo_vigente" = "tipo"
      AND "referencia_vigente" IS NOT DISTINCT FROM "referencia"
      AND "hash_vigente" IS NOT DISTINCT FROM "hash_comprobante")
);