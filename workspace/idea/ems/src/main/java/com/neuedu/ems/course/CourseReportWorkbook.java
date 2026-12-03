package com.neuedu.ems.course;

import com.neuedu.ems.common.ResultCode;
import com.neuedu.ems.entity.mfg.MfgWorkReport;
import com.neuedu.ems.exception.BusinessException;
import com.neuedu.ems.util.ExcelExportUtil;
import jakarta.servlet.http.HttpServletResponse;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.time.format.DateTimeFormatter;
import java.util.List;

@Component
@ConditionalOnProperty(name = "mes.course.export.enabled", havingValue = "true")
public class CourseReportWorkbook {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseReportWorkbook.class);
    private static final String DETAILS = "报工明细";
    private static final DateTimeFormatter DATE_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private final ExcelExportUtil download;

    CourseReportWorkbook(ExcelExportUtil download) {
        this.download = download;
    }

    public void export(HttpServletResponse response, List<MfgWorkReport> reports) {
        download.writeDownload(response, serialize(reports), "生产报工与汇总");
    }

    private byte[] serialize(List<MfgWorkReport> reports) {
        try (var workbook = new XSSFWorkbook(); var output = new ByteArrayOutputStream()) {
            var details = workbook.createSheet(DETAILS);
            var titles = List.of("报工单号", "报工时间", "工位 ID", "审核状态", "合格数量", "不良数量");
            var header = details.createRow(0);
            for (int index = 0; index < titles.size(); index++) {
                header.createCell(index).setCellValue(titles.get(index));
                details.setColumnWidth(index, (index < 2 ? 27 : 15) * 256);
            }
            details.createFreezePane(0, 1);

            int index = 1;
            for (MfgWorkReport report : reports) {
                var row = details.createRow(index++);
                row.createCell(0).setCellValue(report.getReportNo());
                row.createCell(1).setCellValue(report.getReportTime() == null ? "" : DATE_TIME.format(report.getReportTime()));
                row.createCell(2).setCellValue(report.getStationId() == null ? "" : report.getStationId().toString());
                row.createCell(3).setCellValue(report.getAuditStatus());
                row.createCell(4).setCellValue(quantity(report.getQualifiedQuantity()));
                row.createCell(5).setCellValue(quantity(report.getDefectQuantity()));
            }

            var summary = workbook.createSheet("汇总");
            summary.setColumnWidth(0, 16 * 256);
            var count = summary.createRow(0);
            count.createCell(0).setCellValue("报工单数");
            count.createCell(1).setCellValue(reports.size());
            var qualified = summary.createRow(1);
            qualified.createCell(0).setCellValue("合格总量");
            var defects = summary.createRow(2);
            defects.createCell(0).setCellValue("不良总量");
            if (reports.isEmpty()) {
                qualified.createCell(1).setCellValue(0);
                defects.createCell(1).setCellValue(0);
            } else {
                qualified.createCell(1).setCellFormula("SUM('" + DETAILS + "'!E2:E" + index + ")");
                defects.createCell(1).setCellFormula("SUM('" + DETAILS + "'!F2:F" + index + ")");
                workbook.getCreationHelper().createFormulaEvaluator().evaluateAll();
            }

            workbook.write(output);
            return output.toByteArray();
        } catch (IOException | RuntimeException error) {
            LOGGER.error("Course work report XLSX generation failed", error);
            throw new BusinessException(ResultCode.BUSINESS_ERROR.getCode(), "报工 Excel 生成失败，请稍后重试");
        }
    }

    private static double quantity(BigDecimal value) {
        return value == null ? 0 : value.doubleValue();
    }
}
