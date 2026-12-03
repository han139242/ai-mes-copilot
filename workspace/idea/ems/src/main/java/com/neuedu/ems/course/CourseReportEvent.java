package com.neuedu.ems.course;

import java.time.Instant;

record CourseReportEvent(int version, String eventId, long reportId, String reportNo, long workOrderId,
                         Instant auditedAt) {
    static final int CURRENT_VERSION = 1;
}
