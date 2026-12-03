package com.neuedu.ems.course;

import com.neuedu.ems.common.ResultCode;
import com.neuedu.ems.common.ResultData;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

@RestController
@ConditionalOnProperty(name = "mes.course.rpc.enabled", havingValue = "true")
class CourseBusinessController {
    private final CourseRmiClient rmi;
    private final CourseSoapClient soap;
    private final ObjectProvider<CourseGraphStore> graph;
    private final CourseShiftStatistics shiftStats;
    private final JdbcTemplate jdbc;

    CourseBusinessController(CourseRmiClient rmi, CourseSoapClient soap, ObjectProvider<CourseGraphStore> graph,
                             CourseShiftStatistics shiftStats, JdbcTemplate jdbc) {
        this.rmi = rmi;
        this.soap = soap;
        this.graph = graph;
        this.shiftStats = shiftStats;
        this.jdbc = jdbc;
    }

    @GetMapping("/api/dashboard/course-rmi-options")
    ResultData options() {
        return success(Map.of("stations", shiftStats.stations(), "shifts", shiftStats.shifts(), "date", shiftStats.latestBusinessDate()));
    }

    @GetMapping("/api/dashboard/course-shopfloor")
    ResultData shopfloor() {
        List<ShopfloorStation> stations = jdbc.query("""
                SELECT w.workshop_id, w.workshop_name, l.line_id, l.line_name,
                       s.station_id, s.station_code, s.station_name, s.status,
                       COUNT(e.equipment_id) AS equipment_count,
                       COUNT(CASE WHEN e.status = 'RUNNING' THEN 1 END) AS running,
                       COUNT(CASE WHEN e.status IN ('STOPPED', 'FAULT', 'REPAIRING') THEN 1 END) AS attention,
                       COUNT(CASE WHEN e.status = 'MAINTAINING' THEN 1 END) AS maintenance
                FROM factory_station s
                JOIN factory_line l ON l.line_id = s.line_id AND l.deleted_flag = 0
                JOIN factory_workshop w ON w.workshop_id = l.workshop_id AND w.deleted_flag = 0
                LEFT JOIN eam_equipment e ON e.station_id = s.station_id AND e.deleted_flag = 0
                  AND (e.status IS NULL OR e.status <> 'SCRAPPED')
                WHERE s.deleted_flag = 0
                GROUP BY w.workshop_id, w.workshop_name, l.line_id, l.line_name,
                         s.station_id, s.station_code, s.station_name, s.status
                ORDER BY w.workshop_id, l.line_id, s.station_code, s.station_id
                """, (row, index) -> new ShopfloorStation(row.getLong(1), row.getString(2), row.getLong(3), row.getString(4),
                row.getLong(5), row.getString(6), row.getString(7), row.getString(8),
                row.getInt(9), row.getInt(10), row.getInt(11), row.getInt(12)));
        return success(stations);
    }

    @GetMapping("/api/dashboard/course-rmi")
    ResultData shift(@RequestParam(required = false) LocalDate date,
                     @RequestParam(defaultValue = "0") long stationId,
                     @RequestParam(defaultValue = "0") long shiftId) {
        if (stationId < 0 || shiftId < 0
                || stationId > 0 && shiftStats.stations().stream().noneMatch(item -> item.id() == stationId)
                || shiftId > 0 && shiftStats.shifts().stream().noneMatch(item -> item.id() == shiftId)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择有效的工位和班次");
        }
        return success(rmi.read(date == null ? shiftStats.latestBusinessDate() : date, stationId, shiftId));
    }

    @GetMapping("/api/trace/product-lot/{lotNo}/course-soap")
    ResultData soap(@PathVariable String lotNo) {
        return success(soap.read(checkLotNo(lotNo)));
    }

    @GetMapping("/api/trace/product-lot/{lotNo}/course-graph")
    ResultData graph(@PathVariable String lotNo) {
        String reference = checkLotNo(lotNo);
        var store = graph.getIfAvailable();
        if (store == null) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "业务图数据库未启用");
        }
        com.fasterxml.jackson.databind.JsonNode trace;
        try {
            trace = store.trace(reference);
        } catch (RuntimeException failure) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "业务图数据库暂不可用");
        }
        if (trace == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "图库暂未找到该批次，请核对编号或稍后重试");
        }
        return success(trace);
    }

    private String checkLotNo(String lotNo) {
        if (lotNo.isBlank() || lotNo.length() > 64) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "批次号须在 1–64 个字符内");
        }
        return lotNo;
    }

    private ResultData success(Object data) {
        return ResultData.success(ResultCode.SUCCESS, data);
    }

    @ExceptionHandler(ResponseStatusException.class)
    Map<String, Object> courseServiceFailure(ResponseStatusException failure) {
        return Map.of("code", failure.getStatusCode().value(), "msg", failure.getReason());
    }

    record ShopfloorStation(long workshopId, String workshopName, long lineId, String lineName,
                            long stationId, String stationCode, String stationName, String status,
                            int equipmentCount, int running, int attention, int maintenance) { }
}
