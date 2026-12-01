BEGIN;

-- Mantener estable el conjunto de citas entre el diagnóstico y la instalación.
LOCK TABLE "Citas" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
    intervalos_invalidos text;
    solapamientos text;
BEGIN
    SELECT string_agg(id::text, ', ' ORDER BY id)
    INTO intervalos_invalidos
    FROM (
        SELECT id FROM "Citas"
        WHERE estado <> 'CANCELADA'::"EstadoCita" AND hora_inicio >= hora_fin
        ORDER BY id
        LIMIT 25
    ) AS invalidas;

    IF intervalos_invalidos IS NOT NULL THEN
        RAISE EXCEPTION 'H07-01: existen citas no canceladas con intervalo inválido'
            USING DETAIL = 'IDs (hasta 25): ' || intervalos_invalidos,
                  HINT = 'Revise las citas indicadas antes de volver a aplicar la migración.';
    END IF;

    SELECT string_agg(format('%s/%s', primera, segunda), ', ' ORDER BY primera, segunda)
    INTO solapamientos
    FROM (
        SELECT a.id AS primera, b.id AS segunda
        FROM "Citas" a
        JOIN "Citas" b ON a.id < b.id
            AND (a.estudiante_id = b.estudiante_id OR a.docente_id = b.docente_id)
            AND a.hora_inicio < b.hora_fin
            AND b.hora_inicio < a.hora_fin
        WHERE a.estado <> 'CANCELADA'::"EstadoCita"
          AND b.estado <> 'CANCELADA'::"EstadoCita"
        ORDER BY a.id, b.id
        LIMIT 25
    ) AS pares;

    IF solapamientos IS NOT NULL THEN
        RAISE EXCEPTION 'H07-01: existen citas no canceladas con solapamientos'
            USING DETAIL = 'Pares de IDs (hasta 25): ' || solapamientos,
                  HINT = 'Revise las citas indicadas antes de volver a aplicar la migración.';
    END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Citas"
    ADD CONSTRAINT "citas_estudiante_intervalo_excl"
        EXCLUDE USING gist (
            estudiante_id WITH =,
            tsrange(hora_inicio, hora_fin, '[)') WITH &&
        ) WHERE (estado <> 'CANCELADA'::"EstadoCita"),
    ADD CONSTRAINT "citas_docente_intervalo_excl"
        EXCLUDE USING gist (
            docente_id WITH =,
            tsrange(hora_inicio, hora_fin, '[)') WITH &&
        ) WHERE (estado <> 'CANCELADA'::"EstadoCita" AND docente_id IS NOT NULL);

COMMIT;
