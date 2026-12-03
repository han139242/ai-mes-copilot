package com.neuedu.ems.course;

import java.rmi.Remote;
import java.rmi.RemoteException;

public interface CourseShiftRemote extends Remote {
    String query(String credential, String date, long stationId, long shiftId, String requestId) throws RemoteException;
}
