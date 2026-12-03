package com.neuedu.ems.course;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.util.List;

@Component
class CourseTraceSource {
    private final JdbcTemplate jdbc;

    CourseTraceSource(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    Trace byNumber(String lotNo) {
        return find("l.lot_no", lotNo);
    }

    Trace byId(long id) {
        return find("l.product_lot_id", id);
    }

    private Trace find(String column, Object key) {
        return jdbc.query("""
                SELECT l.product_lot_id,l.lot_no,l.status,l.qualified_quantity,w.work_order_id,w.work_order_no,
                       COALESCE(p.product_code,'') AS product_code,COALESCE(p.product_name,'') AS product_name
                  FROM trace_product_lot l
                  JOIN mfg_work_order w ON w.work_order_id=l.work_order_id
                  LEFT JOIN mdm_product p ON p.product_id=l.product_id
                 WHERE l.deleted_flag=0 AND
                """ + column + " = ?", (row, index) -> new Trace(row.getLong(1), row.getString(2),
                row.getString(3), row.getBigDecimal(4), row.getLong(5), row.getString(6),
                row.getString(7), row.getString(8), List.of()), key).stream()
                .findFirst().map(this::withMaterials).orElse(null);
    }

    private Trace withMaterials(Trace lot) {
        List<Material> materials = jdbc.query("""
                SELECT u.usage_id,u.batch_id,b.batch_no,u.material_id,m.material_code,m.material_name,u.used_quantity,'TRACE' AS source
                  FROM trace_material_usage u
                  JOIN wms_material_batch b ON b.batch_id=u.batch_id
                  JOIN mdm_material m ON m.material_id=u.material_id
                 WHERE u.product_lot_id=? AND u.deleted_flag=0
                 UNION ALL
                SELECT -CAST(a.id AS SIGNED),a.batch_id,b.batch_no,a.material_id,
                       m.material_code,m.material_name,a.used_quantity,'APPROVED_REPORT'
                  FROM trace_product_lot l
                  JOIN mfg_task task ON task.work_order_id=l.work_order_id
                  JOIN mfg_work_report r ON r.task_id=task.task_id
                  JOIN mfg_report_material a ON a.report_id=r.report_id
                  JOIN wms_material_batch b ON b.batch_id=a.batch_id
                  JOIN mdm_material m ON m.material_id=a.material_id
                 WHERE l.product_lot_id=? AND r.report_id <= l.source_report_id AND task.deleted_flag=0
                   AND r.audit_status='APPROVED' AND r.deleted_flag=0 AND a.deleted_flag=0 AND a.used_quantity>0
                   AND NOT EXISTS (SELECT 1 FROM trace_product_lot another
                         WHERE another.work_order_id=l.work_order_id AND another.deleted_flag=0
                           AND another.product_lot_id<>l.product_lot_id)
                   AND NOT EXISTS (SELECT 1 FROM trace_material_usage existing
                         WHERE existing.product_lot_id=l.product_lot_id AND existing.report_id=r.report_id
                           AND existing.material_id=a.material_id AND existing.batch_id=a.batch_id
                           AND existing.deleted_flag=0)
                 ORDER BY 1
                """, (row, index) -> new Material(row.getLong(1), row.getLong(2), row.getString(3),
                row.getLong(4), row.getString(5), row.getString(6), row.getBigDecimal(7), row.getString(8)),
                lot.id(), lot.id());
        return new Trace(lot.id(), lot.lotNo(), lot.status(), lot.qualifiedQuantity(), lot.workOrderId(),
                lot.workOrderNo(), lot.productCode(), lot.productName(), materials);
    }

    record Trace(long id, String lotNo, String status, BigDecimal qualifiedQuantity, long workOrderId,
                 String workOrderNo, String productCode, String productName, List<Material> materials) { }

    record Material(long usageId, long batchId, String batchNo, long materialId,
                    String materialCode, String materialName, BigDecimal usedQuantity, String source) { }
}
