// what QtTest's touchEvent() can't send: event times independent of delivery,
// and the compositor taking a touch back (wl_touch.cancel). niri does before it
// runs a key binding, a volume button's too. touch.ts builds it, `import Touch`.
#include <QtCore/qmetaobject.h>
#include <QtGui/qpa/qwindowsysteminterface.h>
#include <QtGui/qpointingdevice.h>
#include <QtGui/qtestsupport_gui.h>
#include <QtGui/qwindow.h>
#include <QtQml/qqml.h>
#include <QtQml/qqmlextensionplugin.h>

class Touch : public QObject {
  Q_OBJECT
public:
  Q_INVOKABLE void send(QWindow *window, int state, int x, int y, ulong timestamp) {
    using QPA = QWindowSystemInterface;
    static const auto *screen = QTest::createTouchDevice();
    QPA::TouchPoint point;
    point.state = static_cast<QEventPoint::State>(state);
    // QtWayland's last touch_up has neither a position nor a focus window.
    if (point.state == QEventPoint::Released) {
      window = nullptr;
    } else {
      point.area = QRectF(0, 0, 4, 4);
      point.area.moveCenter(window->mapToGlobal(QPoint(x, y)));
    }
    QPA::handleTouchEvent<QPA::SynchronousDelivery>(window, timestamp, screen, {point});
  }
  Q_INVOKABLE void cancel(QWindow *window) {
    for (const QInputDevice *d : QInputDevice::devices())
      if (d->type() == QInputDevice::DeviceType::TouchScreen)
        QWindowSystemInterface::handleTouchCancelEvent<QWindowSystemInterface::SynchronousDelivery>(window, static_cast<const QPointingDevice *>(d));
  }
};

class TouchPlugin : public QQmlExtensionPlugin {
  Q_OBJECT
  Q_PLUGIN_METADATA(IID "org.qt-project.Qt.QQmlExtensionInterface/1.0")
public:
  void registerTypes(const char *uri) override { qmlRegisterType<Touch>(uri, 1, 0, "Touch"); }
};
#include "touch.moc"
