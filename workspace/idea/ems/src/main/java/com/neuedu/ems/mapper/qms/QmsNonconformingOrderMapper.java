package com.neuedu.ems.mapper.qms;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.neuedu.ems.entity.qms.QmsNonconformingOrder;
import org.apache.ibatis.annotations.Arg;
import org.apache.ibatis.annotations.ConstructorArgs;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDateTime;

/**
 * 不合格品处理单 Mapper 接口。
 */
@Mapper
public interface QmsNonconformingOrderMapper extends BaseMapper<QmsNonconformingOrder> {
    @Select("""
            SELECT COUNT(CASE WHEN created_time >= #{start} AND created_time < #{end} THEN 1 END) AS total_count,
                   COUNT(CASE WHEN created_time >= #{start} AND created_time < #{end}
                                      AND CAST(status AS BINARY) = 'CLOSED' THEN 1 END) AS closed_count,
                   COUNT(CASE WHEN status IS NULL OR CAST(status AS BINARY) <> 'CLOSED' THEN 1 END) AS open_count
              FROM qms_nonconforming_order
             WHERE deleted_flag = 0
            """)
    @ConstructorArgs({
            @Arg(column = "total_count", javaType = long.class),
            @Arg(column = "closed_count", javaType = long.class),
            @Arg(column = "open_count", javaType = long.class)
    })
    ClosureCounts countClosure(@Param("start") LocalDateTime start, @Param("end") LocalDateTime end);

    record ClosureCounts(long total, long closed, long openCount) { }
}
