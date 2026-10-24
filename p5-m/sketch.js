let colCount = 100;
let rowCount = 60;
let rowSpace = 20;
// let colSpace = 50;
let canX = 1920;
let canY = 1080;
let xSize = canX / colCount;
let ySize = canY / rowCount;
let x = [];
let y = [];
const boxColors = ["#6F91A0", "#E9E8DE", "#C7B38A", "#718273", "#3C5F6A"];

function setup() {
    background('#D5B851');
    frameRate(2);
    createCanvas(canX, canY);

    for (i = 0; i <= colCount; i++) {
        for (j = 0; j <= rowCount; j++) {
            x[i] = i * xSize;
            y[j] = j * ySize;
        }
    }

    console.log(y);
}

function draw() {
    background('#303338');
    for (i = 0; i < colCount; i++) {
        for (j = 0; j < rowCount; j++) {
            var colorChoice = random(0,4);
            colorChoice = round(colorChoice);
            fill(boxColors[colorChoice]);
            noStroke();
            // rect(x[i], y[j], x[i + 1], y[j + 1]);
            ellipse(x[i], y[j], random(4,8));
            noLoop();
        }
    }
}