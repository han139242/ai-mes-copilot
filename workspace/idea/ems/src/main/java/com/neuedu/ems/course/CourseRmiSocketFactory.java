package com.neuedu.ems.course;

import java.io.IOException;
import java.io.Serializable;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.rmi.server.RMIClientSocketFactory;

final class CourseRmiSocketFactory implements RMIClientSocketFactory, Serializable {
    @Override
    public Socket createSocket(String host, int port) throws IOException {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(host, port), 1500);
            socket.setSoTimeout(4000);
            return socket;
        } catch (IOException failure) {
            socket.close();
            throw failure;
        }
    }

    @Override
    public boolean equals(Object other) {
        return other instanceof CourseRmiSocketFactory;
    }

    @Override
    public int hashCode() {
        return CourseRmiSocketFactory.class.hashCode();
    }
}
