package com.neuedu.ems.course;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ClassPathResource;
import org.springframework.ws.config.annotation.EnableWs;
import org.springframework.ws.transport.http.MessageDispatcherServlet;
import org.springframework.ws.wsdl.wsdl11.DefaultWsdl11Definition;
import org.springframework.xml.xsd.SimpleXsdSchema;

@EnableWs
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "mes.course.rpc.server", havingValue = "true")
class CourseSoapConfiguration {
    static final String NAMESPACE = "urn:ai-mes:course:batch-trace:v1";

    @Bean
    ServletRegistrationBean<MessageDispatcherServlet> courseSoapServlet(ApplicationContext context) {
        var servlet = new MessageDispatcherServlet();
        servlet.setApplicationContext(context);
        servlet.setTransformWsdlLocations(true);
        return new ServletRegistrationBean<>(servlet, "/course-soap/*");
    }

    @Bean(name = "batch-trace")
    DefaultWsdl11Definition batchTraceDefinition(SimpleXsdSchema batchTraceSchema) {
        var definition = new DefaultWsdl11Definition();
        definition.setPortTypeName("BatchTracePort");
        definition.setTargetNamespace(NAMESPACE);
        definition.setLocationUri("/course-soap/");
        definition.setSchema(batchTraceSchema);
        return definition;
    }

    @Bean
    SimpleXsdSchema batchTraceSchema() {
        return new SimpleXsdSchema(new ClassPathResource("course/batch-trace.xsd"));
    }
}
