package com.neuedu.ems.course.viewer;

import com.fasterxml.jackson.databind.JsonNode;
import javafx.animation.PauseTransition;
import javafx.application.Application;
import javafx.application.Platform;
import javafx.concurrent.Task;
import javafx.embed.swing.SwingFXUtils;
import javafx.geometry.Insets;
import javafx.geometry.Pos;
import javafx.scene.Scene;
import javafx.scene.chart.BarChart;
import javafx.scene.chart.CategoryAxis;
import javafx.scene.chart.NumberAxis;
import javafx.scene.chart.XYChart;
import javafx.scene.control.Button;
import javafx.scene.control.ComboBox;
import javafx.scene.control.DatePicker;
import javafx.scene.control.Label;
import javafx.scene.control.PasswordField;
import javafx.scene.control.TextField;
import javafx.scene.layout.HBox;
import javafx.scene.layout.Priority;
import javafx.scene.layout.VBox;
import javafx.stage.FileChooser;
import javafx.stage.Stage;
import javafx.util.Duration;
import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVPrinter;

import javax.imageio.ImageIO;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.concurrent.Callable;
import java.util.function.Consumer;

public final class ShiftViewer extends Application {
    private final TextField account = new TextField();
    private final PasswordField password = new PasswordField();
    private final DatePicker date = new DatePicker();
    private final ComboBox<ShiftApi.Choice> station = new ComboBox<>();
    private final ComboBox<ShiftApi.Choice> shift = new ComboBox<>();
    private final Button login = new Button("登录");
    private final Button refresh = new Button("查询产量");
    private final Button export = new Button("导出 CSV");
    private final Label context = new Label("登录后选择要查询的工位和班次。");
    private final Label status = new Label();
    private final BarChart<String, Number> chart = new BarChart<>(new CategoryAxis(), new NumberAxis());
    private ShiftApi api;
    private Scene scene;
    private String token;
    private JsonNode current;
    private Path snapshotDirectory;

    @Override
    public void start(Stage stage) {
        var args = getParameters().getNamed();
        String endpoint = args.getOrDefault("base", "http://127.0.0.1:5181");
        api = new ShiftApi(endpoint);
        if (args.containsKey("snapshot-dir")) snapshotDirectory = Path.of(args.get("snapshot-dir"));

        var title = new Label("班次产量");
        title.getStyleClass().add("viewer-title");
        var subtitle = new Label("台灯制造 MES · JavaFX 只读看板");
        subtitle.getStyleClass().add("viewer-note");
        account.setPromptText("MES 账号");
        password.setPromptText("MES 密码");
        account.setAccessibleText("MES 账号");
        password.setAccessibleText("MES 密码");
        date.setAccessibleText("班次归属日期");
        station.setAccessibleText("工位");
        shift.setAccessibleText("班次");
        station.setPromptText("工位");
        shift.setPromptText("班次");
        station.setPrefWidth(220);
        shift.setPrefWidth(155);
        date.setEditable(false);
        refresh.setDisable(true);
        export.setDisable(true);
        login.getStyleClass().add("primary-action");
        refresh.getStyleClass().add("primary-action");
        login.setOnAction(event -> login());
        password.setOnAction(event -> login());
        refresh.setOnAction(event -> query());
        export.setOnAction(event -> export(stage));

        chart.setAnimated(false);
        chart.setLegendVisible(false);
        chart.getYAxis().setLabel("件");
        chart.setCategoryGap(80);
        context.setWrapText(true);
        status.setWrapText(true);
        var credentials = new HBox(10, account, password, login);
        var filters = new HBox(10, date, station, shift, refresh, export);
        credentials.setAlignment(Pos.CENTER_LEFT);
        filters.setAlignment(Pos.CENTER_LEFT);
        var content = new VBox(13, subtitle, title, credentials, filters, context, chart, status);
        content.setPadding(new Insets(28));
        VBox.setVgrow(chart, Priority.ALWAYS);
        scene = new Scene(content, 920, 600);
        scene.getStylesheets().add(ShiftViewer.class.getResource("viewer.css").toExternalForm());
        stage.setTitle("灯智造 MES · 班次产量");
        stage.setMinWidth(830);
        stage.setMinHeight(520);
        stage.setScene(scene);
        stage.show();

        if (snapshotDirectory != null) {
            account.setText("admin");
            password.setText(System.getenv("COURSE_LOGIN_PASSWORD"));
            login();
        }
    }

    private void login() {
        if (account.getText().isBlank() || password.getText().isBlank()) {
            fail(new IllegalArgumentException("请填写 MES 账号与密码"));
            return;
        }
        String username = account.getText().trim();
        String passphrase = password.getText();
        password.clear();
        token = null;
        current = null;
        chart.getData().clear();
        context.setText("正在核验账号权限。");
        run(() -> {
            var sessionToken = api.login(username, passphrase);
            return new Session(sessionToken, api.options(sessionToken));
        }, session -> {
            token = session.token();
            var args = getParameters().getNamed();
            date.setValue(args.containsKey("date") ? LocalDate.parse(args.get("date")) : session.options().date());
            station.getItems().setAll(session.options().stations());
            shift.getItems().setAll(session.options().shifts());
            select(station, args.get("station-id"));
            select(shift, args.get("shift-id"));
            query();
        });
    }

    private void select(ComboBox<ShiftApi.Choice> input, String id) {
        var selected = input.getItems().stream().filter(choice -> Long.toString(choice.id()).equals(id)).findFirst();
        input.getSelectionModel().select(selected.orElse(input.getItems().getFirst()));
    }

    private void query() {
        var day = date.getValue();
        if (day == null) { fail(new IllegalArgumentException("请选择归属日期")); return; }
        var stationId = station.getValue().id();
        var shiftId = shift.getValue().id();
        run(() -> api.shift(token, day, stationId, shiftId), this::render);
    }

    private void render(JsonNode result) {
        current = result;
        var bars = new XYChart.Series<String, Number>();
        bars.getData().add(new XYChart.Data<>("合格", result.path("qualifiedQuantity").decimalValue()));
        bars.getData().add(new XYChart.Data<>("不良", result.path("defectQuantity").decimalValue()));
        chart.getData().setAll(java.util.List.of(bars));
        context.setText("%s / %s　%s 至 %s".formatted(result.path("station").path("name").asText(),
                result.path("shift").path("name").asText(), result.path("start").asText(), result.path("end").asText()));
        status.setText("已审核 %s 笔　合格 %s 件　不良 %s 件　·　%s 更新".formatted(result.path("reportCount").asText(),
                result.path("qualifiedQuantity").asText(), result.path("defectQuantity").asText(), LocalTime.now().withNano(0)));
        if (snapshotDirectory != null) snapshot();
    }

    private void export(Stage stage) {
        var picker = new FileChooser();
        picker.setTitle("导出班次产量");
        picker.setInitialFileName("班次产量-" + current.path("start").asText().substring(0, 10) + ".csv");
        picker.getExtensionFilters().add(new FileChooser.ExtensionFilter("CSV", "*.csv"));
        var file = picker.showSaveDialog(stage);
        if (file == null) return;
        try {
            writeCsv(file.toPath(), current);
            status.setText("已导出 " + file.getName());
        } catch (IOException failure) { fail(failure); }
    }

    private static void writeCsv(Path file, JsonNode result) throws IOException {
        try (var output = Files.newBufferedWriter(file)) {
            output.write('\uFEFF');
            try (var csv = new CSVPrinter(output, CSVFormat.EXCEL)) {
                csv.printRecord("工位", "班次", "统计开始", "统计结束", "报工笔数", "合格件数", "不良件数");
                csv.printRecord(csvLabel(result.path("station").path("name").asText()),
                        csvLabel(result.path("shift").path("name").asText()),
                        result.path("start").asText(), result.path("end").asText(), result.path("reportCount").asInt(),
                        result.path("qualifiedQuantity").decimalValue(), result.path("defectQuantity").decimalValue());
            }
        }
    }

    private static String csvLabel(String label) {
        return label.stripLeading().matches("(?s)^[=+@-].*") ? "'" + label : label;
    }

    private <T> void run(Callable<T> action, Consumer<T> onSuccess) {
        login.setDisable(true);
        refresh.setDisable(true);
        export.setDisable(true);
        status.setText("正在读取 MES…");
        var task = new Task<T>() {
            @Override protected T call() throws Exception { return action.call(); }
        };
        task.setOnSucceeded(event -> {
            enableControls();
            onSuccess.accept(task.getValue());
            export.setDisable(current == null);
        });
        task.setOnFailed(event -> {
            enableControls();
            fail(task.getException());
        });
        Thread.ofVirtual().start(task);
    }

    private void enableControls() {
        login.setDisable(false);
        refresh.setDisable(token == null);
        export.setDisable(current == null);
    }

    private void fail(Throwable failure) {
        status.setText(failure.getMessage());
        if (snapshotDirectory != null) {
            System.err.println("Shift viewer validation failed: " + failure.getMessage());
            Platform.exit();
        }
    }

    private void snapshot() {
        var paint = new PauseTransition(Duration.millis(700));
        paint.setOnFinished(event -> {
            try {
                Files.createDirectories(snapshotDirectory);
                ImageIO.write(SwingFXUtils.fromFXImage(scene.snapshot(null), null), "png", snapshotDirectory.resolve("course-javafx.png").toFile());
                writeCsv(snapshotDirectory.resolve("course-javafx-shift.csv"), current);
                Files.writeString(snapshotDirectory.resolve("course-javafx.json"), current.toPrettyString());
            } catch (IOException failure) { fail(failure); }
            Platform.exit();
        });
        paint.play();
    }

    private record Session(String token, ShiftApi.Options options) { }

    public static void main(String[] args) { launch(args); }
}
