package cn.oxfactory.controlprobe;
interface IControlProbe {
    String status() = 1;
    void openLease(int seconds) = 2;
    String execute(String request) = 3;
    byte[] capture() = 4;
    void closeLease() = 5;
    void destroy() = 16777114;
}
