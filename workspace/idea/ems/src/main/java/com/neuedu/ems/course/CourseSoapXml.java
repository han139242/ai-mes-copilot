package com.neuedu.ems.course;

import org.w3c.dom.Element;
import org.xml.sax.InputSource;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.StringReader;
import java.math.BigDecimal;

final class CourseSoapXml {
    private CourseSoapXml() { }

    static Element parse(String body) throws Exception {
        var factory = DocumentBuilderFactory.newDefaultInstance();
        factory.setNamespaceAware(true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        return factory.newDocumentBuilder().parse(new InputSource(new StringReader(body))).getDocumentElement();
    }

    static String field(Element element, String name) {
        var matches = element.getElementsByTagNameNS(CourseSoapConfiguration.NAMESPACE, name);
        return matches.getLength() == 0 ? "" : matches.item(0).getTextContent();
    }

    static void add(StringBuilder xml, String field, String value) {
        String escaped = value == null ? "" : value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        xml.append('<').append(field).append('>').append(escaped).append("</").append(field).append('>');
    }

    static String decimal(BigDecimal value) {
        return value == null ? "0" : value.toPlainString();
    }
}
