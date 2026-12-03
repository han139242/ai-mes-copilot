package com.neuedu.ems.course;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;

@Component
class CourseShiftStatistics {
    private final JdbcTemplate jdbc;

    CourseShiftStatistics(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    List<Station> stations() {
        return jdbc.query("""
                SELECT station_id,station_name FROM factory_station WHERE deleted_flag=0 ORDER BY station_id
                """, (row, index) -> new Station(row.getLong(1), row.getString(2)));
    }

    List<Shift> shifts() {
        return jdbc.query("""
                SELECT shift_id,shift_name,start_time,end_time
                  FROM org_shift WHERE deleted_flag=0 AND start_time IS NOT NULL AND end_time IS NOT NULL
                 ORDER BY start_time,shift_id
                """, (row, index) -> new Shift(row.getLong(1), row.getString(2),
                row.getObject(3, LocalTime.class), row.getObject(4, LocalTime.class)));
    }

    // Pair a report with the shift in which it actually occurred. An after-midnight
    // report belongs to the previous business date if its shift crosses midnight.
    private static final String MATCHED_REPORTS = """
            SELECT r.station_id,s.shift_id,
                   IF(s.end_time <= s.start_time AND TIME(r.report_time) < s.end_time,
                      DATE_SUB(DATE(r.report_time), INTERVAL 1 DAY), DATE(r.report_time)) AS shift_day
              FROM mfg_work_report r
              JOIN factory_station st ON st.station_id=r.station_id AND st.deleted_flag=0
              JOIN org_shift s ON s.deleted_flag=0 AND (
                   (s.end_time > s.start_time AND TIME(r.report_time) >= s.start_time AND TIME(r.report_time) < s.end_time)
                   OR (s.end_time <= s.start_time AND (TIME(r.report_time) >= s.start_time OR TIME(r.report_time) < s.end_time)))
             WHERE r.deleted_flag=0 AND r.audit_status='APPROVED'
            """;
    private static final String MOST_RECENT = " ORDER BY r.report_time DESC,r.report_id DESC,s.shift_id LIMIT 1";

    LocalDate latestBusinessDate() {
        return jdbc.query(MATCHED_REPORTS + MOST_RECENT, (row, index) -> row.getObject("shift_day", LocalDate.class))
                .stream().findFirst().orElseGet(LocalDate::now);
    }

    Output read(LocalDate date, long stationId, long shiftId) {
        List<Shift> availableShifts = shifts();
        List<Station> availableStations = stations();
        var last = jdbc.query(MATCHED_REPORTS + """
                 AND r.report_time >= ? AND r.report_time < ?
                 AND (?=0 OR r.station_id=?) AND (?=0 OR s.shift_id=?)
                HAVING shift_day=?
                """ + MOST_RECENT, (row, index) -> new Anchor(row.getLong("station_id"), row.getLong("shift_id")),
                date.atStartOfDay(), date.plusDays(2).atStartOfDay(), stationId, stationId, shiftId, shiftId, date)
                .stream().findFirst().orElse(null);
        long chosenShift = shiftId > 0 ? shiftId : last == null ? availableShifts.getFirst().id() : last.shiftId();
        long chosenStation = stationId > 0 ? stationId : last == null ? availableStations.getFirst().id() : last.stationId();
        Shift shift = availableShifts.stream().filter(item -> item.id() == chosenShift).findFirst().orElseThrow();
        Station station = availableStations.stream().filter(item -> item.id() == chosenStation).findFirst().orElseThrow();
        var start = shift.startOn(date);
        var end = shift.endOn(date);
        return jdbc.queryForObject("""
                SELECT COUNT(*), COALESCE(SUM(qualified_quantity),0), COALESCE(SUM(defect_quantity),0)
                  FROM mfg_work_report
                 WHERE audit_status='APPROVED' AND deleted_flag=0 AND station_id=?
                   AND report_time >= ? AND report_time < ?
                """, (row, index) -> new Output(station, shift, start, end, row.getLong(1),
                row.getBigDecimal(2), row.getBigDecimal(3)), station.id(), start, end);
    }

    record Station(long id, String name) { }
    record Shift(long id, String name, LocalTime start, LocalTime end) {
        LocalDateTime startOn(LocalDate day) { return day.atTime(start); }
        LocalDateTime endOn(LocalDate day) { return (end.isAfter(start) ? day : day.plusDays(1)).atTime(end); }
    }
    private record Anchor(long stationId, long shiftId) { }
    record Output(Station station, Shift shift, LocalDateTime start, LocalDateTime end, long reportCount,
                  BigDecimal qualifiedQuantity, BigDecimal defectQuantity) { }
}
