package cn.oxfactory.phonecontrol;
interface IPhoneControl {
    String configure(String json) = 1;
    String call(String json) = 2;
    void heartbeat() = 3;
    void close() = 4;
    void destroy() = 16777114;
}
